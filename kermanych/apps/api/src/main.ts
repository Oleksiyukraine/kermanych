import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { secureDataDir } from "./registry/private-paths";
import { RegistryService } from "./registry/registry.service";
import { setAppVersion, type RegistryBackups } from "./registry/registry-backups";
import { MachineResourcesService } from "./machine/machine-resources.service";
import { seedDemo } from "./preview/seed";
import { setBrowserHost, type BrowserHost } from "./browser/browser-host";
import { setKeepAwake, type KeepAwake } from "./minion/keep-awake";
import { setPresence, type PresenceProbe } from "./remote/presence";
import { setScheduleTray, type ScheduleTrayListener } from "./schedules/schedule-tray";
import { setPowerSource, type PowerSource } from "./schedules/wake-gate";
import { isPreviewApi, previewOrigins, previewRefusal } from "./auth/preview-origin";
import { setUiProof, uiProofFor } from "./auth/ui-proof";
import { rememberProjectSecrets } from "./secrets/known-secrets";
import { ChildLedger, setChildLedger } from "./runtime/child-ledger";
import { OmpServices, setOmpServices } from "./runtime/omp-services";
import { setPathRefresh, type PathRefresh } from "./runtime/path-refresh";
import { setWorktreeTrash, WorktreeTrash } from "./worktree/worktree-trash";

export type {
  BrowserActionResult,
  BrowserConsoleEntry,
  BrowserDialogInfo,
  BrowserHost,
  BrowserNetworkEntry,
  BrowserPageInfo,
  BrowserTarget,
  BrowserViewport,
} from "./browser/browser-host";
export type { KeepAwake } from "./minion/keep-awake";
export type { Presence, PresenceProbe } from "./remote/presence";
export type { ScheduleTrayListener } from "./schedules/schedule-tray";
export type { PowerEvent, PowerSource } from "./schedules/wake-gate";
export type { PathRefresh } from "./runtime/path-refresh";
export type { RegistryBackups } from "./registry/registry-backups";
// The secret values the api has met, masked in the desktop app's log file (secrets/known-secrets.ts).
export { knownSecretValues } from "./secrets/known-secrets";

// Build + start the Kermanych API. Exported so the Electron main process can host
// it in-process; still self-runs for standalone `node dist/main.js` / `pnpm dev:api`.
// `browser` is the desktop app's session browser (browser/browser-host.ts); without it no
// session gets the browser tools. `keepAwake` is its power-save blocker
// (minion/keep-awake.ts), held while a «Посіпака» run or a scheduled agent run is in progress, or
// while «Пульт» is on and an agent works or waits; without it the machine sleeps as usual.
// `presence` tells whether the operator is at the computer (remote/presence.ts): «Пульт» sends no
// push while they are; without it — or when it answers `unknown` — they count as away.
// `schedules` hears whether any scheduled task is enabled
// and the next firing (schedules/schedule-tray.ts) — at start and on every change — for the
// desktop app's menu-bar icon and background mode. `power` hands in the system's suspend and
// resume (schedules/wake-gate.ts): after a sleep a scheduled agent waits for a full wake.
// `refreshPath` re-reads the login shell's PATH (runtime/path-refresh.ts), for a tool installed
// while the app runs.
// `uiKey` is the desktop app's per-launch secret, also handed to its renderer: only a request
// carrying it (or the current bearer, or a trusted dev-ui Origin) may hand over a session
// (auth/ui-proof.ts).
// `version` is the installed app's version (registry/registry-backups.ts): its first start keeps a
// copy of the registry before the schema changes. A dev run has none.
export async function bootstrap(
  opts: { port?: number; browser?: BrowserHost; keepAwake?: KeepAwake; presence?: PresenceProbe; schedules?: ScheduleTrayListener; power?: PowerSource; refreshPath?: PathRefresh; uiKey?: string; version?: string } = {},
): Promise<{ app: INestApplication; url: string }> {
  setBrowserHost(opts.browser);
  setKeepAwake(opts.keepAwake);
  setPresence(opts.presence);
  setScheduleTray(opts.schedules);
  setPowerSource(opts.power);
  setPathRefresh(opts.refreshPath);
  setAppVersion(opts.version);
  setUiProof(uiProofFor(opts.uiKey, process.env.KERMANYCH_UI_ORIGINS));
  // Before anything writes there; the ledger below is the first.
  secureDataDir();
  // Before Nest: the agents and previews a crashed predecessor left running are stopped first, so
  // the ports they held are free and nothing of theirs is mistaken for this api's. From here on
  // every omp child and preview step is written down until it exits (runtime/child-ledger.ts).
  const ledger = new ChildLedger();
  await ledger.open().catch((err: unknown) => console.warn(`[children] ledger unavailable: ${(err as Error).message}`));
  setChildLedger(ledger);
  // A removed worktree takes the services its agents started through omp's daemon with it, and
  // the startup sweep stops those of trees that are already gone (runtime/omp-services.ts).
  setOmpServices(new OmpServices());
  // A removed worktree is moved aside and deleted in the background (worktree/worktree-trash.ts).
  setWorktreeTrash(new WorktreeTrash());
  // Images ride message/create payloads as base64 (omp caps each at 20 MiB),
  // so lift the body limit well past Express's 100 KB default.
  // `abortOnError: false`: by default Nest answers a provider that cannot be built (a damaged
  // registry file) with process.exit(1), which takes the desktop app down before it can say why.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, abortOnError: false });
  app.useBodyParser("json", { limit: "64mb" });
  app.useBodyParser("urlencoded", { extended: true, limit: "64mb" });
  // A preview api answers only its own page (auth/preview-origin.ts), to the browser as well.
  app.enableCors({ origin: isPreviewApi() ? previewOrigins() : "*" });
  if (isPreviewApi() && !previewOrigins().length) console.warn(`[preview] ${previewRefusal()}`);
  app.setGlobalPrefix("api", { exclude: [] });
  app.enableShutdownHooks();
  // Only a preview api sets KERMANYCH_SEED (the repository's .kermanych/preview.json); the real api never
  // does, so its registry is never touched. Idempotent on an already-populated DB.
  if (process.env.KERMANYCH_SEED) seedDemo(app.get(RegistryService));
  // Before the first service starts to work and log: listen() runs their init hooks.
  rememberProjectSecrets(app.get(RegistryService));
  const port = opts.port ?? (Number(process.env.PORT) || 4317);
  await app.listen(port, "127.0.0.1");
  const url = `http://127.0.0.1:${port}`;
  console.log(`Kermanych API on ${url}`);
  return { app, url };
}

// The ids of the projects this machine's registry knows, for the desktop app's own sweep of the
// session-browser partitions (`persist:kermanych-browser-<projectId>`) that deleted projects left
// on disk. Undefined for an api on a custom KERMANYCH_DB (a preview api, a demo): it knows none
// of the real projects, and a sweep by it would wipe their logins.
export function knownProjectIds(app: INestApplication): Set<string> | undefined {
  if (process.env.KERMANYCH_DB) return undefined;
  return new Set(app.get(RegistryService).listProjects().map((p) => p.id));
}

// The registry's copies, for the desktop app's «Копії даних» row; undefined for a temporary database.
export function registryBackups(app: INestApplication): RegistryBackups | undefined {
  return app.get(RegistryService).backups;
}

// The session browser's live-view cap (docs/specs/2026-12-17-performance-16gb.md, decision 4):
// the applied «Ресурси машини» profile's `browserViews`, null while no profile is applied. The
// desktop app reads it at every eviction decision of its session browser.
export function browserViewsLimit(app: INestApplication): number | null {
  return app.get(MachineResourcesService).active()?.browserViews ?? null;
}

if (require.main === module) void bootstrap();
