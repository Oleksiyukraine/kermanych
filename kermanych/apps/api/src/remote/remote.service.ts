// apps/api/src/remote/remote.service.ts
// «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md): the operator's phone watches and steers
// this computer's agents through the operator's Tailscale tailnet. This service owns all of it on
// the api side:
//   - RemoteState — the switch, the Tailscale checks, the serve phase, the paired phones — read by
//     «Налаштування → Пульт» and the bottom-bar mark (decision 7) through
//     RemoteController and every change published as `remote_update` on supervisor.events$;
//   - the lifecycle (decision 6): on → find the CLI, check the tailnet, start the RemoteServer on
//     127.0.0.1, `tailscale serve` our own HTTPS port to it; off → the rule removed, the server
//     stopped, the phones' sockets closed (the phones stay paired); a crash's leftover rule of ours
//     removed at the next start while off;
//   - pairing and devices (decision 5), through RemotePhone and Pairings;
//   - the live feed to the phones (RemoteFeed), Web Push on a question or a failure while the
//     operator is away (decision 4, presence.ts), and the `remote` keep-awake holder while an
//     agent works or waits (decision 9);
//   - decision 10's Linux operator step;
//   - the AI hint next to «Перевірити знову» (docs/specs/2026-12-14-remote-ai-hint.md): the checks
//     again, then one tool-less model answer over the facts of remote-hint.ts.
//
// A preview api (KERMANYCH_PREVIEW=1) never changes the computer's Tailscale config: it reads the
// checks and reports «blocked» with the reason.
import { Inject, Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { Subscription } from "rxjs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { toString as qrToString } from "qrcode";
import { generateVAPIDKeys, sendNotification, type RequestOptions } from "web-push";
import {
  ACTIVE_STATUSES,
  REMOTE_DEVICE_IDLE_MS,
  REMOTE_HTTPS_PORT_DEFAULT,
  remotePushKind,
  type ApiErrorCode,
  type ApiErrorParams,
  type Locale,
  type RemoteDevice,
  type RemoteHint,
  type RemotePairing,
  type RemotePhase,
  type RemotePush,
  type RemotePushSubscription,
  type RemoteState,
  type RemoteTailscale,
  type ServerEvent,
  type Session,
} from "@kermanych/core";
import { FAST_MODEL, FAST_THINKING } from "../assistant/models";
import { AuthService } from "../auth/auth.service";
import { CodedError } from "../management/coded-error";
import { holdAwake } from "../minion/keep-awake";
import { runOneShot } from "../runtime/one-shot";
import { RegistryService, type RemoteDeviceRow } from "../registry/registry.service";
import { SupervisorService } from "../supervisor/supervisor.service";
import { Pairings } from "./pairing";
import { operatorAway } from "./presence";
import { RemoteFeed } from "./remote-feed";
import { RemotePhone } from "./remote-phone";
import { remoteHintFacts, remoteHintPrompt } from "./remote-hint";
import { RemoteServer } from "./remote-server";
import { chooseHttpsPort, isOurServeTarget, PORT_SPAN, Tailscale } from "./tailscale";

/** One Web Push delivery; web-push's sendNotification in the api, a fake in the specs. */
export type SendPush = (sub: RemotePushSubscription, payload: string, opts: RequestOptions) => Promise<unknown>;

/** The AI hint's one model call: prompt in, markdown out. runOneShot in the api, a fake in the specs. */
export type AskModel = (prompt: string) => Promise<string>;

// The operator waits on the icon: a fast model at low effort answers a few sentences in ~10 s, so
// a minute means stuck (decision 5).
const HINT_TURN_TIMEOUT_MS = 60_000;

// Tool-less from the home directory: the answer comes from the facts in the prompt, and no
// repository's rules belong in it.
const askModel: AskModel = async (prompt) =>
  (
    await runOneShot({
      cwd: homedir(),
      prompt,
      noTools: true,
      model: FAST_MODEL,
      thinking: FAST_THINKING,
      startedAt: Date.now(),
      turnTimeoutMs: HINT_TURN_TIMEOUT_MS,
    })
  ).text;

/** What a spec swaps in. The api registers none of it: every field falls back to the real thing. */
export type RemoteDeps = {
  tailscale?: Tailscale;
  sendPush?: SendPush;
  ask?: AskModel;
  /** The built phone client; `null` = none (the server answers 503). Default: @kermanych/remote's dist. */
  clientDir?: string | null;
  now?: () => number;
};
export const REMOTE_DEPS = Symbol("REMOTE_DEPS");

// The VAPID `sub` claim: who to contact about this sender. The project's home, not a person.
const VAPID_SUBJECT = "https://github.com/Oleksiyukraine/kermanych";
// A question an hour old is still worth the buzz; older, the phone shows it on opening anyway.
const PUSH_TTL_S = 3600;
const PUSH_TIMEOUT_MS = 15_000;

const previewBlocked = () =>
  new CodedError(
    "remote_preview_blocked",
    "Це попередній перегляд Керманича: він не змінює налаштування Tailscale цього комп'ютера, тому «Пульт» тут не вмикається.",
  );

// Why serve failed or is blocked, for the status line: a coded error keeps its code so the UI
// words it in its locale; the CLI's own output has none and is shown as it is.
type RemoteFault = { message: string; code?: ApiErrorCode; params?: ApiErrorParams };
const faultOf = (err: unknown): RemoteFault =>
  err instanceof CodedError ? { message: err.message, code: err.code, params: err.params } : { message: (err as Error).message };

const isPreview = (): boolean => process.env.KERMANYCH_PREVIEW === "1";

// The desktop app bundles the client next to the api; a dev checkout has it in the workspace.
// Not built (or not shipped) → undefined, and the server says how to build it.
function defaultClientDir(): string | undefined {
  try {
    return join(dirname(require.resolve("@kermanych/remote/package.json")), "dist");
  } catch {
    return undefined;
  }
}

function toDevice(d: RemoteDeviceRow): RemoteDevice {
  return { id: d.id, name: d.name, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, push: d.push !== undefined };
}

@Injectable()
export class RemoteService implements OnModuleInit, OnModuleDestroy {
  private phase: RemotePhase = "off";
  private error?: RemoteFault;
  private url?: string;
  private checks: RemoteTailscale = { installed: false, running: false, https: false, operator: true };
  private cli?: string;
  private pkexec?: string;
  // Our rule as it stands: removed with exactly the CLI and port that added it.
  private served?: { cli: string; port: number };
  private server?: RemoteServer;
  private events?: Subscription;
  // Every session as last seen while on, for the push rule's transition (remotePushKind).
  private readonly lastSeen = new Map<string, Pick<Session, "status" | "stalled">>();
  // Lifecycle steps run one at a time: a switch flipped twice, a recheck and the quit never interleave.
  private chain: Promise<void> = Promise.resolve();

  private readonly tailscale: Tailscale;
  private readonly sendPush: SendPush;
  private readonly ask: AskModel;
  private readonly clientDir: string | undefined;
  private readonly now: () => number;
  private readonly pairings: Pairings;
  private readonly feed: RemoteFeed;
  readonly phone: RemotePhone;

  constructor(
    private registry: RegistryService,
    private supervisor: SupervisorService,
    auth: AuthService,
    @Optional() @Inject(REMOTE_DEPS) deps: RemoteDeps | null = null,
  ) {
    this.tailscale = deps?.tailscale ?? new Tailscale();
    this.sendPush = deps?.sendPush ?? ((sub, payload, opts) => sendNotification(sub, payload, opts));
    this.ask = deps?.ask ?? askModel;
    this.clientDir = deps?.clientDir === null ? undefined : (deps?.clientDir ?? defaultClientDir());
    this.now = deps?.now ?? Date.now;
    this.pairings = new Pairings(this.now);
    this.feed = new RemoteFeed({ sessions: () => supervisor.activeSessions(), session: (id) => supervisor.mergedSession(id), projects: () => registry.listProjects() });
    this.phone = new RemotePhone({
      registry,
      supervisor,
      auth,
      feed: this.feed,
      pairings: this.pairings,
      login: () => this.checks.login,
      host: () => this.checks.dnsName ?? "",
      vapidPublicKey: () => registry.getRemoteSettings().vapidPublic ?? "",
      changed: (removed) => {
        for (const id of removed) this.server?.disconnectDevice(id);
        this.publish();
      },
      now: this.now,
    });
    // Signed out on the computer: the phones' sockets close, and their reconnect hears `signed_out`.
    auth.onClear(() => this.server?.disconnectAll());
  }

  // Not awaited: the Tailscale checks spawn the CLI, and the api must not wait for them to listen.
  onModuleInit(): void {
    this.ensureVapid();
    this.prune();
    void this.queue(() => this.boot());
  }

  // On quit our rule goes with the server (nothing would answer behind it); the switch stays, so
  // the next start brings «Пульт» back.
  async onModuleDestroy(): Promise<void> {
    await this.queue(() => this.teardown());
  }

  /** The lifecycle steps queued so far, settled. For the specs. */
  settled(): Promise<void> {
    return this.chain;
  }

  state(): RemoteState {
    const { enabled } = this.registry.getRemoteSettings();
    return {
      enabled,
      phase: this.phase,
      ...(this.phase === "on" && this.url ? { url: this.url } : {}),
      tailscale: { ...this.checks },
      devices: this.registry.listRemoteDevices().map(toDevice),
      ...(this.error
        ? {
            error: this.error.message,
            ...(this.error.code ? { errorCode: this.error.code } : {}),
            ...(this.error.params ? { errorParams: this.error.params } : {}),
          }
        : {}),
      platform: this.tailscale.platform,
      pkexec: this.pkexec !== undefined,
    };
  }

  /** PUT /remote. On: answers `starting` at once, the rest arrives as `remote_update`. Off: awaited. */
  async setEnabled(enabled: boolean): Promise<RemoteState> {
    this.registry.setRemoteSettings({ ...this.registry.getRemoteSettings(), enabled });
    if (enabled) {
      if (this.phase !== "on") this.set("starting");
      void this.queue(() => this.apply());
      return this.state();
    }
    await this.queue(async () => {
      await this.teardown();
      this.set("off");
    });
    return this.state();
  }

  /** POST /remote/recheck: the checks again, and serve again when on. */
  async recheck(): Promise<RemoteState> {
    await this.queue(() => this.boot());
    return this.state();
  }

  /**
   * POST /remote/hint: the checks again (decision 2), then the model's short answer over the
   * fresh state and the CLI's own answer (decisions 3–4). The model's failures (no omp, a timeout)
   * are runOneShot's coded errors.
   */
  async hint(locale: Locale): Promise<RemoteHint> {
    const state = await this.recheck();
    const cli = this.cli;
    const diagnosis = cli ? { cli: cli.replace(homedir(), "~"), ...(await this.tailscale.diagnose(cli)) } : undefined;
    const text = await this.ask(remoteHintPrompt(remoteHintFacts(state, diagnosis), locale));
    return { state: this.state(), text };
  }

  /** POST /remote/operator (decision 10): `pkexec tailscale set --operator=$USER`, then the checks again. */
  async setOperator(): Promise<RemoteState> {
    if (isPreview()) throw previewBlocked();
    if (this.tailscale.platform !== "linux") throw new CodedError("remote_operator_linux_only", "Крок оператора Tailscale потрібен лише на Linux.");
    await this.queue(async () => {
      const cli = this.tailscale.findCli();
      if (!cli) throw new CodedError("remote_tailscale_missing", "Tailscale не встановлено.");
      const pkexec = this.tailscale.findPkexec();
      const command = "sudo tailscale set --operator=$USER";
      if (!pkexec) throw new CodedError("remote_pkexec_missing", `pkexec не знайдено — виконай у терміналі: ${command}`, { command });
      await this.tailscale.setOperator(cli, pkexec);
    });
    return this.recheck();
  }

  /** POST /remote/pairing: a fresh one-time code and its QR, replacing any unused one. Only while on. */
  async createPairing(): Promise<RemotePairing> {
    if (this.phase !== "on" || !this.url)
      throw new CodedError("remote_not_running", "«Пульт» ще не працює — увімкни його і дочекайся, поки всі перевірки пройдуть.");
    const p = this.pairings.create();
    const link = `${this.url}/#pair=${p.code}`;
    const qrSvg = await qrToString(link, { type: "svg", margin: 1 });
    return { link, short: p.short, expiresAt: new Date(p.expiresAt).toISOString(), qrSvg };
  }

  /** DELETE /remote/devices/:id — «Відключити»: the key stops working and the phone's sockets close at once. */
  removeDevice(id: string): RemoteState {
    if (!this.registry.removeRemoteDevice(id)) throw new Error("device not found");
    this.server?.disconnectDevice(id);
    this.publish();
    return this.state();
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  private queue(step: () => Promise<void>): Promise<void> {
    const next = this.chain.then(step);
    this.chain = next.catch(() => {});
    return next;
  }

  // Start and recheck alike: on → serve; off → only the checks (the section shows them before
  // the switch is flipped) and the crash cleanup.
  private async boot(): Promise<void> {
    if (this.registry.getRemoteSettings().enabled) return this.apply();
    try {
      await this.detect();
      await this.removeLeftover();
    } catch (err) {
      console.warn(`[remote] tailscale check failed: ${(err as Error).message}`);
    }
    this.publish();
  }

  // The checks of spec → Tailscale; true when every prerequisite holds.
  private async detect(): Promise<boolean> {
    this.cli = this.tailscale.findCli();
    this.pkexec = this.tailscale.findPkexec();
    const linux = this.tailscale.platform === "linux";
    if (!this.cli) {
      this.checks = { installed: false, running: false, https: false, operator: !linux };
      return false;
    }
    const status = await this.tailscale.status(this.cli);
    const operator = await this.tailscale.isOperator(this.cli);
    this.checks = { installed: true, ...status, operator };
    return status.running && status.https && !!status.dnsName && operator;
  }

  private async apply(): Promise<void> {
    if (!this.registry.getRemoteSettings().enabled) return;
    this.prune();
    let ready: boolean;
    try {
      ready = await this.detect();
    } catch (err) {
      await this.teardown();
      return this.set("error", faultOf(err));
    }
    if (isPreview()) {
      await this.teardown();
      return this.set("blocked", faultOf(previewBlocked()));
    }
    if (!ready) {
      // A prerequisite went missing under a running «Пульт» (tailscaled stopped, signed out):
      // nothing is served until the operator fixes it and rechecks.
      await this.teardown();
      return this.set("blocked");
    }
    if (this.phase !== "on") this.set("starting");
    const cli = this.cli!;
    try {
      this.server ??= new RemoteServer(this.phone, { clientDir: this.clientDir });
      const localPort = await this.server.start();
      const settings = this.registry.getRemoteSettings();
      const port = chooseHttpsPort(await this.tailscale.serveStatus(cli), settings.httpsPort);
      if (port === undefined) {
        const [from, to] = [REMOTE_HTTPS_PORT_DEFAULT, REMOTE_HTTPS_PORT_DEFAULT + PORT_SPAN - 1];
        throw new CodedError(
          "remote_ports_taken",
          `Порти ${from}–${to} у tailscale serve зайняті іншими правилами — звільни один і натисни «Перевірити ще раз».`,
          { from: String(from), to: String(to) },
        );
      }
      if (this.served && (this.served.port !== port || this.served.cli !== cli)) await this.serveOff();
      await this.tailscale.serveOn(cli, port, localPort);
      this.served = { cli, port };
      if (settings.httpsPort !== port) this.registry.setRemoteSettings({ ...this.registry.getRemoteSettings(), httpsPort: port });
      this.url = `https://${this.checks.dnsName}:${port}`;
      this.listen();
      this.set("on");
    } catch (err) {
      await this.teardown();
      this.set("error", faultOf(err));
    }
  }

  // Everything «on» holds, released. Phase and publish are the caller's.
  private async teardown(): Promise<void> {
    this.events?.unsubscribe();
    this.events = undefined;
    this.lastSeen.clear();
    this.pairings.withdraw();
    this.url = undefined;
    await this.serveOff();
    const server = this.server;
    this.server = undefined;
    await server?.stop();
    holdAwake("remote", false);
  }

  private async serveOff(): Promise<void> {
    const served = this.served;
    this.served = undefined;
    if (!served || isPreview()) return;
    await this.tailscale.serveOff(served.cli, served.port).catch((err: Error) => console.warn(`[remote] tailscale serve off: ${err.message}`));
  }

  // After a crash while on, our rule outlives the server it pointed at. With «Пульт» off at the
  // next start it is removed — only when the stored port's rule is still a proxy to 127.0.0.1,
  // the shape of ours; anything else there is the operator's and stays.
  private async removeLeftover(): Promise<void> {
    const port = this.registry.getRemoteSettings().httpsPort;
    if (isPreview() || !this.cli || port === undefined) return;
    const targets = (await this.tailscale.serveStatus(this.cli)).get(port);
    if (targets?.length && targets.every(isOurServeTarget)) await this.tailscale.serveOff(this.cli, port);
  }

  private set(phase: RemotePhase, error?: RemoteFault): void {
    this.phase = phase;
    this.error = error;
    this.awake();
    this.publish();
  }

  private publish(): void {
    this.supervisor.publish({ type: "remote_update", state: this.state() });
  }

  // VAPID keys are made once and kept (spec → Notifications and presence): a new pair would
  // orphan every phone's push subscription.
  private ensureVapid(): void {
    const s = this.registry.getRemoteSettings();
    if (s.vapidPublic && s.vapidPrivate) return;
    const keys = generateVAPIDKeys();
    this.registry.setRemoteSettings({ ...s, vapidPublic: keys.publicKey, vapidPrivate: keys.privateKey });
  }

  // Decision 5's sweep: the devices unused for REMOTE_DEVICE_IDLE_MS go, with their sockets.
  private prune(): void {
    const gone = this.registry.pruneRemoteDevices(new Date(this.now() - REMOTE_DEVICE_IDLE_MS).toISOString());
    for (const id of gone) this.server?.disconnectDevice(id);
    if (gone.length) this.publish();
  }

  // ── While on: the feed, push, keep-awake ──────────────────────────────────

  private listen(): void {
    if (this.events) return;
    for (const s of this.supervisor.mergedSessions()) this.lastSeen.set(s.id, { status: s.status, stalled: s.stalled });
    this.feed.list();
    this.events = this.supervisor.events$.subscribe((e) => this.onEvent(e));
  }

  private onEvent(e: ServerEvent): void {
    if (e.type === "remote_update") return;
    try {
      for (const out of this.feed.map(e)) this.server?.broadcast(out);
    } catch (err) {
      console.warn(`[remote] feed: ${(err as Error).message}`);
      return;
    }
    if (e.type === "session_update") {
      const prev = this.lastSeen.get(e.session.id);
      this.lastSeen.set(e.session.id, { status: e.session.status, stalled: e.session.stalled });
      const kind = remotePushKind(prev, e.session);
      // A «Тестування» run is on no list of the phone's, yet nobody else would notice it hanging.
      const listed = this.feed.isListed(e.session.id);
      if (kind && (listed || (kind === "stalled" && e.session.testRun))) void this.push(e.session, kind, !listed);
    }
    if (e.type === "pr_ask_failed") {
      const s = this.feed.current().find((x) => x.id === e.sessionId);
      if (s) void this.push(s, "turn");
    }
    // Not off the feed: a session closed after the merge has left the phone's list by now.
    if (e.type === "pr_loop_update" && e.state?.afterMerge) {
      const s = this.supervisor.mergedSession(e.sessionId);
      if (s) void this.push(s, "merged");
    }
    if (e.type === "session_removed") this.lastSeen.delete(e.sessionId);
    if (e.type === "session_update" || e.type === "session_removed" || e.type === "project_update" || e.type === "project_removed") this.awake();
  }

  // Decision 9: awake while «Пульт» is on and a listed agent works or waits for an answer.
  private awake(): void {
    holdAwake("remote", this.phase === "on" && this.feed.current().some((s) => ACTIVE_STATUSES.includes(s.status)));
  }

  // Decision 4: a push on a transition into a question (in plain text too), a settled turn that
  // awaits the operator (core awaitsOperator) or a failure, on a stalled turn and on a merged PR, only while «Пульт» is on and
  // the operator is not at the computer (presence unknown counts as away). The payload is the
  // project, the title and the kind — never conversation text: it travels through Apple's or
  // Google's push service. A subscription the push service no longer knows (404/410) is cleared.
  private async push(s: Session, kind: RemotePush["kind"], unlisted = false): Promise<void> {
    if (this.phase !== "on" || !operatorAway()) return;
    const { vapidPublic, vapidPrivate } = this.registry.getRemoteSettings();
    if (!vapidPublic || !vapidPrivate) return;
    const project = this.registry.listProjects().find((p) => p.id === s.projectId)?.name ?? "";
    const payload = JSON.stringify({ sessionId: s.id, project, title: s.name, kind, ...(unlisted ? { unlisted: true as const } : {}) } satisfies RemotePush);
    const opts: RequestOptions = {
      TTL: PUSH_TTL_S,
      urgency: "high",
      timeout: PUSH_TIMEOUT_MS,
      vapidDetails: { subject: VAPID_SUBJECT, publicKey: vapidPublic, privateKey: vapidPrivate },
    };
    await Promise.all(
      this.registry.listRemoteDevices().map(async (d) => {
        if (!d.push) return;
        try {
          await this.sendPush(d.push, payload, opts);
        } catch (err) {
          const status = err && typeof err === "object" && "statusCode" in err ? err.statusCode : undefined;
          if (status === 404 || status === 410) {
            this.registry.setRemoteDevicePush(d.id, undefined);
            this.publish();
          } else console.warn(`[remote] push to ${d.name}: ${(err as Error).message}`);
        }
      }),
    );
  }
}
