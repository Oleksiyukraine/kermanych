// apps/api/src/runtime/omp-services.ts
// The services agents start through omp's daemon (the `bash` tool's named long-lived services):
// `omp __omp_worker_shell_process`, a child of `omp __omp_worker_daemon`, whose parent is launchd.
// They belong to the daemon, not to the omp child Kermanych spawned, so they are in no agent's
// process group and the child ledger never sees them; and a service survives the agent that
// started it by design. A finished session's dev server kept its port and ran its deleted
// branch's code until the machine rebooted.
//
// The daemon files every unit under the agent's working directory (`scope.dir`), which for a
// Kermanych agent is its worktree. So the services of a tree are found by that path and stopped
// through the daemon itself (`omp ps stop <id>`), which takes down their whole process tree. Only
// the scope counts: a service the operator's own omp started from elsewhere is never stopped,
// even when its cwd lies inside a tree. Only `proc` units: an MCP server is held by the leases of
// the omp sessions using it and stops with the last of them.
//
// The api imports nothing global by default: bootstrap() installs the client (setOmpServices),
// so specs never list or stop the operator's real services.
import { execFile } from "node:child_process";
import { sep } from "node:path";

// `omp ps stop` waits for the unit to exit, its SIGKILL after the daemon's grace included.
const OMP_PS_TIMEOUT_MS = 20_000;

export type OmpService = { id: string; key: string; scopeDir: string };

// stdout of `omp <args>`, or undefined when omp is missing, failed or timed out.
export type RunOmp = (args: string[]) => Promise<string | undefined>;

function runOmp(args: string[]): Promise<string | undefined> {
  const { promise, resolve } = Promise.withResolvers<string | undefined>();
  execFile("omp", args, { timeout: OMP_PS_TIMEOUT_MS, maxBuffer: 1 << 24 }, (err, stdout) => resolve(err ? undefined : String(stdout)));
  return promise;
}

// One scope of `omp ps --all --json`: its units, as far as this file reads them. The CLI's own
// output, read defensively below: a field of another shape skips the unit, never throws.
type Report = { scope?: { kind?: unknown; dir?: unknown }; units?: { id?: unknown; kind?: unknown; key?: unknown; pids?: unknown }[] };

// `path` is `root` itself or lies inside it.
export function within(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

export class OmpServices {
  constructor(private readonly run: RunOmp = runOmp) {}

  // Every service of the daemon that still has a process, in a project scope. Empty when omp is
  // missing or no daemon runs: `omp ps` never starts one.
  async running(): Promise<OmpService[]> {
    const out = await this.run(["ps", "--all", "--json"]);
    if (!out) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(out);
    } catch {
      return [];
    }
    const reports: unknown = parsed && typeof parsed === "object" && "reports" in parsed ? parsed.reports : undefined;
    if (!Array.isArray(reports)) return [];
    const services: OmpService[] = [];
    for (const r of reports as Report[]) {
      const dir = r?.scope?.kind === "project" ? r.scope.dir : undefined;
      if (typeof dir !== "string" || !dir || !Array.isArray(r.units)) continue;
      for (const u of r.units) {
        if (u?.kind !== "proc" || typeof u.id !== "string" || !Array.isArray(u.pids) || !u.pids.length) continue;
        services.push({ id: u.id, key: typeof u.key === "string" ? u.key : u.id, scopeDir: dir });
      }
    }
    return services;
  }

  // Stop every running service whose scope is accepted by `owned`; the ones stopped. Best effort:
  // a stop omp refuses is logged and the rest still go.
  async stopWhere(owned: (scopeDir: string) => boolean | Promise<boolean>, why: string): Promise<OmpService[]> {
    const all = await this.running();
    const verdicts = await Promise.all(all.map((s) => owned(s.scopeDir)));
    const doomed = all.filter((_, i) => verdicts[i]);
    await Promise.all(
      doomed.map(async (s) => {
        console.warn(`[omp-services] stopping ${s.key} of ${s.scopeDir}: ${why}`);
        if ((await this.run(["ps", "stop", s.id, "--json"])) === undefined) console.warn(`[omp-services] omp could not stop ${s.key} (${s.id})`);
      }),
    );
    return doomed;
  }
}

let current: OmpServices | undefined;

export function setOmpServices(services: OmpServices | undefined): void {
  current = services;
}

export function ompServices(): OmpServices | undefined {
  return current;
}
