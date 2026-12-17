// apps/api/src/remote/tailscale.ts
// «Пульт» reaches the phone through the operator's tailnet (docs/specs/2026-11-24-mobile-remote-control.md,
// decision 2): `tailscale serve` gives this computer a real certificate on
// `https://<host>.<tailnet>.ts.net:<port>` and proxies it to the remote server on 127.0.0.1. This
// module is everything the api asks the `tailscale` CLI: where it is, whether this computer is in
// a tailnet with HTTPS certificates, whether this Linux user may change its serve config, and the
// serve rule of our own port on and off (decision 6). Decision 10's `pkexec tailscale set
// --operator=<user>` is here too.
//
// The parsers are pure and exported (the CLI's JSON in, plain values out), so the spec feeds them
// fixtures; the process calls go through an injectable runner and host, so the service's spec
// fakes the CLI and never touches a real tailnet.
//
// Tailscale reference: https://tailscale.com/docs/features/tailscale-serve — `serve --bg
// --https=<port> <target>` adds a persistent rule, `serve --https=<port> off` removes exactly that
// one, and the proxied request carries `Tailscale-User-Login` for tailnet users and for users the
// device was shared with.
import { accessSync, constants } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { REMOTE_HTTPS_PORT_DEFAULT, type RemoteTailscale } from "@kermanych/core";
import { lastLines, run, ToolError, type RunOptions, type RunResult } from "../device/device-proc";
import { CodedError } from "../management/coded-error";

/** One CLI call; `run` from device-proc in the api, a fake in the specs. */
export type TailscaleRun = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

/** What the finder and the operator check read of the machine. */
export type TailscaleHost = {
  platform: NodeJS.Platform;
  /** `$PATH`. */
  path: string;
  executable: (file: string) => boolean;
  user: () => { username: string; uid: number };
};

/** `tailscale status --json`, reduced to what «Пульт» checks. */
export type TailscaleStatus = Pick<RemoteTailscale, "running" | "https" | "dnsName" | "login">;

// The tailnet ports tried for our rule: the default and the next ten. A port the operator's own
// serve config uses is skipped (decision 6: their config stays untouched).
export const PORT_SPAN = 11;

// `status`, `serve status`, `debug prefs`: local IPC answers, quick. `serve` itself may wait for
// the control plane (and, with HTTPS off in the tailnet, for the operator to approve it in a
// browser — it never ends on its own then). `set --operator` behind pkexec waits for the
// operator's password in the system dialog.
const QUERY_TIMEOUT_MS = 10_000;
const SERVE_TIMEOUT_MS = 20_000;
const OPERATOR_TIMEOUT_MS = 180_000;

// macOS: the App Store / standalone app bundle's binary doubles as the CLI (taken first, see
// findCli); Homebrew's formula installs `tailscale` under its prefix, which a GUI app's PATH
// (launched from the Dock) usually lacks.
const MACOS_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const MACOS_CLI = ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"];

export function realTailscaleHost(): TailscaleHost {
  return {
    platform: process.platform,
    path: process.env.PATH ?? "",
    executable: (file) => {
      try {
        accessSync(file, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    user: () => {
      const u = userInfo();
      return { username: u.username, uid: u.uid };
    },
  };
}

// ── Pure parsers ────────────────────────────────────────────────────────────

/** The first executable `name` on PATH, then the platform's fixed spots. */
export function findOnPath(name: string, host: TailscaleHost, extra: readonly string[] = []): string | undefined {
  for (const dir of host.path.split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    if (host.executable(file)) return file;
  }
  return extra.find((file) => host.executable(file));
}

type StatusJson = {
  BackendState?: unknown;
  Self?: { DNSName?: unknown; UserID?: unknown } | null;
  CertDomains?: unknown;
  User?: Record<string, { LoginName?: unknown } | null> | null;
};

/**
 * `tailscale status --json`. `running`: tailscaled runs and is signed in (`BackendState` is
 * `Running`; `NeedsLogin`, `Stopped`, `Starting` are not). `https`: the tailnet hands this computer
 * a certificate — `CertDomains` lists names only while MagicDNS and HTTPS certificates are both on.
 * `login`: the tailnet user this computer is signed in as, `User[Self.UserID].LoginName` (a tagged
 * computer has a synthetic user; the identity check then compares against that).
 * Anything unreadable reads as not running.
 */
export function parseTailscaleStatus(text: string): TailscaleStatus {
  let j: StatusJson;
  try {
    j = JSON.parse(text) as StatusJson;
  } catch {
    return { running: false, https: false };
  }
  if (!j || typeof j !== "object") return { running: false, https: false };
  const running = j.BackendState === "Running";
  const rawDns = typeof j.Self?.DNSName === "string" ? j.Self.DNSName.replace(/\.$/, "") : "";
  const https = Array.isArray(j.CertDomains) && j.CertDomains.some((d) => typeof d === "string" && d.length > 0);
  const userId = j.Self?.UserID;
  const user = userId !== undefined && userId !== null && j.User ? j.User[String(userId)] : undefined;
  const login = typeof user?.LoginName === "string" && user.LoginName ? user.LoginName : undefined;
  return { running, https, ...(rawDns ? { dnsName: rawDns } : {}), ...(login ? { login } : {}) };
}

/**
 * What the AI hint (docs/specs/2026-12-14-remote-ai-hint.md) tells the model about this
 * computer's Tailscale beyond the four checks. Decision 4: no hostnames, tailnet names, IPs or
 * logins — only the CLI's own non-JSON words, which are the evidence, and those capped.
 */
export type TailscaleDiagnosis = {
  /** `json` — `status --json` answered JSON; `text` — something else, exit 0; `failed` — a non-zero exit with no JSON; `timeout` — no answer in time. */
  answer: "json" | "text" | "failed" | "timeout";
  exitCode?: number | null;
  /** The CLI's last lines when it did not answer JSON (the macOS app's GUI text, «failed to connect»…). */
  output?: string;
  version?: string;
  /** `Running`, `NeedsLogin`, `Stopped`, `Starting`, … */
  backendState?: string;
  /** Tailscale's own warnings. */
  health?: string[];
  magicDns?: boolean;
  /** The other devices of the tailnet; `sameUser` — signed in as this computer's user. */
  peers?: { os: string; online: boolean; sameUser: boolean }[];
};

// The CLI's non-JSON words sent to the model: enough for an error, never a dump.
const DIAGNOSIS_OUTPUT_LINES = 6;
const DIAGNOSIS_OUTPUT_CHARS = 600;
// A tailnet of hundreds of devices says nothing more about «Пульт» than its first ones do.
const DIAGNOSIS_PEERS = 30;

type DiagnosisJson = {
  Version?: unknown;
  BackendState?: unknown;
  Health?: unknown;
  CurrentTailnet?: { MagicDNSEnabled?: unknown } | null;
  Self?: { UserID?: unknown } | null;
  Peer?: Record<string, { OS?: unknown; Online?: unknown; UserID?: unknown } | null> | null;
};

function clipOutput(text: string): string | undefined {
  const lines = text.trim().split(/\r?\n/).slice(-DIAGNOSIS_OUTPUT_LINES).join("\n").trim();
  return lines ? lines.slice(0, DIAGNOSIS_OUTPUT_CHARS) : undefined;
}

/** `tailscale status --json`'s raw answer → the diagnosis. Pure; `timedOut` for a call killed by its timeout. */
export function diagnoseStatus(r: { code: number | null; stdout: string; stderr: string; timedOut?: boolean }): TailscaleDiagnosis {
  const said = clipOutput(`${r.stdout}\n${r.stderr}`);
  if (r.timedOut) return { answer: "timeout", ...(said ? { output: said } : {}) };
  let j: DiagnosisJson | undefined;
  try {
    const parsed = JSON.parse(r.stdout) as unknown;
    if (parsed && typeof parsed === "object") j = parsed as DiagnosisJson;
  } catch {
    j = undefined;
  }
  if (!j) return { answer: r.code === 0 ? "text" : "failed", exitCode: r.code, ...(said ? { output: said } : {}) };
  const selfUser = j.Self?.UserID;
  const peers = Object.values(j.Peer ?? {})
    .filter((p): p is NonNullable<typeof p> => !!p && typeof p === "object")
    .slice(0, DIAGNOSIS_PEERS)
    .map((p) => ({
      os: typeof p.OS === "string" && p.OS ? p.OS : "unknown",
      online: p.Online === true,
      sameUser: selfUser !== undefined && selfUser !== null && p.UserID === selfUser,
    }));
  const health = Array.isArray(j.Health) ? j.Health.filter((h): h is string => typeof h === "string" && h.length > 0) : [];
  const magicDns = j.CurrentTailnet?.MagicDNSEnabled;
  return {
    answer: "json",
    ...(typeof j.Version === "string" ? { version: j.Version } : {}),
    ...(typeof j.BackendState === "string" ? { backendState: j.BackendState } : {}),
    ...(health.length ? { health } : {}),
    ...(typeof magicDns === "boolean" ? { magicDns } : {}),
    peers,
  };
}

type ServeConfigJson = {
  TCP?: Record<string, { HTTPS?: unknown; HTTP?: unknown; TCPForward?: unknown } | null> | null;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: unknown; Path?: unknown; Text?: unknown } | null> | null } | null> | null;
  Foreground?: Record<string, ServeConfigJson | null> | null;
};

/**
 * `tailscale serve status --json` (ipn.ServeConfig): every tailnet port that has a rule, with what
 * it serves — a proxy target (`http://127.0.0.1:3000`), `path:<dir>`, `text:…`, `tcp:<forward>`, or
 * `?` for a port listed without a handler we can read. Foreground (non-`--bg`) sessions' rules
 * count too: their ports are taken while they run. Empty output (no config) is no ports.
 */
export function parseServeStatus(text: string): Map<number, string[]> {
  const used = new Map<number, string[]>();
  if (!text.trim()) return used;
  let j: ServeConfigJson;
  try {
    j = JSON.parse(text) as ServeConfigJson;
  } catch {
    return used;
  }
  const add = (port: number, target: string) => {
    if (!Number.isInteger(port) || port <= 0) return;
    const list = used.get(port) ?? [];
    if (!list.includes(target)) list.push(target);
    used.set(port, list);
  };
  const walk = (c: ServeConfigJson | null | undefined) => {
    if (!c || typeof c !== "object") return;
    for (const [hostPort, web] of Object.entries(c.Web ?? {})) {
      const port = Number(hostPort.slice(hostPort.lastIndexOf(":") + 1));
      for (const h of Object.values(web?.Handlers ?? {})) {
        if (typeof h?.Proxy === "string") add(port, h.Proxy);
        else if (typeof h?.Path === "string") add(port, `path:${h.Path}`);
        else if (typeof h?.Text === "string") add(port, `text:${h.Text}`);
        else add(port, "?");
      }
    }
    for (const [key, tcp] of Object.entries(c.TCP ?? {})) {
      const port = Number(key);
      if (typeof tcp?.TCPForward === "string") add(port, `tcp:${tcp.TCPForward}`);
      else if (!used.has(port)) add(port, "?");
    }
    for (const fg of Object.values(c.Foreground ?? {})) walk(fg);
  };
  walk(j);
  return used;
}

/**
 * A rule of ours: a proxy to the remote server, which always listens on 127.0.0.1 (on a port that
 * changes per start). Used for the leftover cleanup at startup and to keep our stored port.
 */
export function isOurServeTarget(target: string): boolean {
  return /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(target);
}

/**
 * The tailnet HTTPS port for our rule: the stored one is kept for good (a paired phone's URL does
 * not move) unless another target took it since; otherwise the first of 8443…8453 nobody uses.
 * Undefined when all of them are taken.
 */
export function chooseHttpsPort(used: ReadonlyMap<number, readonly string[]>, stored: number | undefined): number | undefined {
  if (stored !== undefined && (used.get(stored) ?? []).every(isOurServeTarget)) return stored;
  for (let p = REMOTE_HTTPS_PORT_DEFAULT; p < REMOTE_HTTPS_PORT_DEFAULT + PORT_SPAN; p++) if (!used.has(p)) return p;
  return undefined;
}

/**
 * Linux (decision 10): whether this user may change the serve config — root, or the user
 * `tailscale set --operator` named (`OperatorUser` in `tailscale debug prefs`).
 */
export function parseOperator(prefsText: string, user: { username: string; uid: number }): boolean {
  if (user.uid === 0) return true;
  try {
    const j = JSON.parse(prefsText) as { OperatorUser?: unknown };
    return typeof j?.OperatorUser === "string" && j.OperatorUser === user.username;
  } catch {
    return false;
  }
}

/**
 * The error of a failed `tailscale serve`. With HTTPS (or Serve) not enabled in the tailnet the CLI
 * prints a consent link and waits for it to be approved — the operator needs that link, so it is a
 * coded error the UI words around it; anything else is the CLI's own last lines, shown as they are.
 */
export function serveFailure(err: unknown): Error {
  if (!(err instanceof ToolError)) return new Error((err as Error)?.message ?? String(err));
  const said = `${err.stdout}\n${err.stderr}`.trim();
  const consent = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0];
  if (consent)
    return new CodedError(
      "remote_serve_consent",
      `Tailscale просить увімкнути Serve і HTTPS-сертифікати у твоїй мережі. Відкрий ${consent}, підтверди і натисни «Перевірити ще раз».`,
      { url: consent },
    );
  return new Error(said && err.code === null ? `${err.message}: ${lastLines(said, 6)}` : err.message);
}

// ── Process calls ───────────────────────────────────────────────────────────

export class Tailscale {
  constructor(
    private runner: TailscaleRun = run,
    readonly host: TailscaleHost = realTailscaleHost(),
  ) {}

  get platform(): NodeJS.Platform {
    return this.host.platform;
  }

  /**
   * The CLI, or undefined when Tailscale is not installed (spec → Tailscale → «Find the CLI»).
   * macOS: the app bundle's binary first. It is the only CLI that talks to the App Store /
   * standalone app's daemon; a Homebrew `tailscale` left on PATH talks only to Homebrew's own
   * `tailscaled` and reads «failed to connect» next to a running app. That binary is the GUI as
   * well: every call runs it with TAILSCALE_BE_CLI=1 (see `exec`).
   */
  findCli(): string | undefined {
    if (this.host.platform === "darwin" && this.host.executable(MACOS_APP_CLI)) return MACOS_APP_CLI;
    return findOnPath("tailscale", this.host, this.host.platform === "darwin" ? MACOS_CLI : []);
  }

  /** Linux: `pkexec`, for the operator step's system password dialog (decision 10). */
  findPkexec(): string | undefined {
    return this.host.platform === "linux" ? findOnPath("pkexec", this.host) : undefined;
  }

  /** A stopped tailscaled answers with an error and no JSON: that is «not running», not a failure. */
  async status(cli: string): Promise<TailscaleStatus> {
    const r = await this.exec(cli, ["status", "--json"], { timeoutMs: QUERY_TIMEOUT_MS, allowFail: true });
    return parseTailscaleStatus(r.stdout.toString("utf8"));
  }

  /** The AI hint's facts: `status --json` once more, kept raw enough to tell a GUI reply or a hang from a stopped Tailscale. */
  async diagnose(cli: string): Promise<TailscaleDiagnosis> {
    try {
      const r = await this.exec(cli, ["status", "--json"], { timeoutMs: QUERY_TIMEOUT_MS, allowFail: true });
      return diagnoseStatus({ code: r.code, stdout: r.stdout.toString("utf8"), stderr: r.stderr });
    } catch (err) {
      // `run` rejects only on a timeout (the macOS app's binary starting its GUI never exits) or
      // a spawn failure, which `allowFail` does not cover.
      const timedOut = err instanceof ToolError && / did not finish in /.test(err.message);
      if (timedOut) return diagnoseStatus({ code: null, stdout: err.stdout, stderr: err.stderr, timedOut });
      const output = clipOutput((err as Error).message);
      return { answer: "failed", ...(output ? { output } : {}) };
    }
  }

  /** Always true off Linux: there `tailscale serve` needs no extra right. */
  async isOperator(cli: string): Promise<boolean> {
    if (this.host.platform !== "linux") return true;
    const user = this.host.user();
    if (user.uid === 0) return true;
    const r = await this.exec(cli, ["debug", "prefs"], { timeoutMs: QUERY_TIMEOUT_MS, allowFail: true });
    return r.code === 0 && parseOperator(r.stdout.toString("utf8"), user);
  }

  async serveStatus(cli: string): Promise<Map<number, string[]>> {
    const r = await this.exec(cli, ["serve", "status", "--json"], { timeoutMs: QUERY_TIMEOUT_MS, allowFail: true });
    return r.code === 0 ? parseServeStatus(r.stdout.toString("utf8")) : new Map();
  }

  /** Our rule on: the tailnet's `https://<host>:<httpsPort>` → the remote server. Throws `serveFailure`. */
  async serveOn(cli: string, httpsPort: number, localPort: number): Promise<void> {
    try {
      await this.exec(cli, ["serve", "--bg", `--https=${httpsPort}`, `http://127.0.0.1:${localPort}`], { timeoutMs: SERVE_TIMEOUT_MS });
    } catch (err) {
      throw serveFailure(err);
    }
  }

  /** Our rule off — only that port's rule, the operator's own config stays (decision 6). */
  async serveOff(cli: string, httpsPort: number): Promise<void> {
    try {
      await this.exec(cli, ["serve", `--https=${httpsPort}`, "off"], { timeoutMs: SERVE_TIMEOUT_MS });
    } catch (err) {
      throw serveFailure(err);
    }
  }

  /**
   * The CLI, always with TAILSCALE_BE_CLI=1 (docs/specs/2026-12-14-tailscale-app-cli-mode.md). The
   * macOS app's binary acts as the CLI only in a shell-like environment (TERM, SHLVL) or with that
   * switch; the packaged Kermanych opened from the Dock has neither, and the binary then tries to
   * start a second GUI, prints «Cannot run Tailscale GUI», exits 0, and every check reads «not
   * running». Any other `tailscale` ignores the variable.
   */
  private exec(cli: string, args: string[], opts: RunOptions): Promise<RunResult> {
    return this.runner(cli, args, { ...opts, env: { ...process.env, TAILSCALE_BE_CLI: "1" } });
  }

  /** Decision 10: `pkexec <cli> set --operator=<user>` — the system's own password dialog, once. */
  async setOperator(cli: string, pkexec: string): Promise<void> {
    const { username } = this.host.user();
    try {
      await this.runner(pkexec, [cli, "set", `--operator=${username}`], { timeoutMs: OPERATOR_TIMEOUT_MS });
    } catch (err) {
      throw new Error((err as Error).message);
    }
  }
}
