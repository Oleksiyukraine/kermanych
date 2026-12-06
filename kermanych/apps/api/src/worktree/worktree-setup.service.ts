// apps/api/src/worktree/worktree-setup.service.ts
// The worktree's setup (docs/specs/2026-12-02-worktree-setup.md): the `setup` command of the
// worktree's `.kermanych/worktree.json`, run after the worktree is created (and its carry files
// copied) and before the agent's first prompt, or again on «Запустити ще раз».
//
// One run per session at a time. The run's state is the session row's `worktree_setup`
// (decision 4: it outlives restarts); its log is a ring of the last LOG_LINES lines in memory,
// mirrored to `<root>/<sessionId>.log` so the panel still shows it after a restart. Every change
// goes out on `changes$`; the supervisor pushes the session and, once a run ended, starts what
// waited for it (decision 5). A run cut short by the api quitting stays `running` on the row,
// and the next start runs it again (decision 11).
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Observable, Subject } from "rxjs";
import { WORKTREE_SETUP_DEFAULT_MINUTES, type WorktreeSetupInfo, type WorktreeSetupLogs, type WorktreeSetupRun } from "@kermanych/core";
import { RegistryService } from "../registry/registry.service";
import { minutes, spawnShellStep, stopShellStep, stripAnsi, type ShellStep } from "../runtime/shell-step";
import { readWorktreeConfig, worktreeEnv } from "./worktree-config";

export type WorktreeSetupOptions = {
  // One `<sessionId>.log` per session below it.
  root: string;
  // A minute of `timeoutMinutes`. Mutable so specs can shorten it; the api never changes it.
  minuteMs: number;
  // SIGTERM → SIGKILL on a timeout or a forget.
  killGraceMs: number;
  // The same on api shutdown, shorter: the desktop app awaits it on quit.
  shutdownGraceMs: number;
};

// `ended`: the session's run is over (or nothing ran), so what waited for it may go on.
export type WorktreeSetupChange = { sessionId: string; ended: boolean };

// Lines kept per session (decision 4).
const LOG_LINES = 2000;

type Active = {
  run: number;
  step?: ShellStep;
  done: Promise<void>;
  // Kermanych cut it short (a forget, a quit): its outcome is not the command's.
  stopping: boolean;
};

type LogRing = { run: number; lines: { seq: number; text: string }[]; file?: WriteStream };

@Injectable()
export class WorktreeSetupService implements OnModuleDestroy {
  readonly opts: WorktreeSetupOptions = {
    root: join(process.env.KERMANYCH_SKILLS_HOME ?? join(homedir(), ".kermanych"), "worktree-setup"),
    minuteMs: 60_000,
    killGraceMs: 5_000,
    shutdownGraceMs: 2_000,
  };
  private active = new Map<string, Active>();
  private logs = new Map<string, LogRing>();
  private seq = 0;
  private runs = 0;
  private changes = new Subject<WorktreeSetupChange>();
  readonly changes$: Observable<WorktreeSetupChange> = this.changes.asObservable();

  constructor(private readonly registry: RegistryService) {}

  async onModuleDestroy(): Promise<void> {
    await Promise.all(
      [...this.active.values()].map((a) => {
        a.stopping = true;
        return a.step ? stopShellStep(a.step, this.opts.shutdownGraceMs) : Promise.resolve();
      }),
    );
  }

  // A run is in flight: messages and the agent's start wait for it.
  running(id: string): boolean {
    return this.active.has(id);
  }

  // GET /sessions/:id/worktree-setup: the file as it is in the worktree now, and the latest run.
  async info(id: string): Promise<WorktreeSetupInfo> {
    const s = this.registry.listSessions().find((x) => x.id === id);
    if (!s) throw new Error("session not found");
    const config = s.worktreePath ? (await readWorktreeConfig(s.worktreePath)).status : ({ kind: "missing" } as const);
    return { config, run: s.worktreeSetup ?? null };
  }

  // Start the session's setup in its worktree, unless one runs already. Resolves once it is known
  // whether anything runs: true while a run is in flight (`running` holds from now until it
  // ends); false when there is nothing to wait for — no worktree, no file, a file without
  // `setup`, or an invalid file, which is recorded at once as a failed run (the agent gets the
  // file's error to fix). A file without `setup` clears an earlier run: the stage goes.
  // `only`: a repository that joined a running session (its project's id) — the trees prepared
  // before it are left as they are, and so is their run when the newcomer has nothing to run.
  async start(id: string, only?: string): Promise<boolean> {
    if (this.active.has(id)) return true;
    const s = this.registry.listSessions().find((x) => x.id === id);
    const projects = this.registry.listProjects();
    const own = s && projects.find((p) => p.id === s.projectId);
    if (!s?.worktreePath || !own?.localRepoPath) return false;
    const { promise: done, resolve: finish } = Promise.withResolvers<void>();
    const entry: Active = { run: ++this.runs, done, stopping: false };
    // Claimed before the first await: a second start (a double click) finds this one.
    this.active.set(id, entry);
    // Decision 16: a cross-repo session's every worktree, the main one first, each with its own
    // file, checkout and `.env`. A linked repository whose project is gone from this machine has
    // nothing to prepare.
    const all = [
      { projectId: own.id, name: own.name, repo: own.localRepoPath, dir: s.worktreePath },
      ...(s.extraRepos ?? []).flatMap((r) => {
        const p = projects.find((x) => x.id === r.projectId);
        return p?.localRepoPath && r.worktreePath ? [{ projectId: p.id, name: p.name, repo: p.localRepoPath, dir: r.worktreePath }] : [];
      }),
    ];
    const trees = only ? all.filter((t) => t.projectId === only) : all;
    const cross = all.length > 1;
    const files = await Promise.all(trees.map((t) => readWorktreeConfig(t.dir)));
    const startedAt = new Date().toISOString();
    const invalid = files.findIndex((f) => f.status.kind === "invalid");
    const steps = trees.flatMap((t, i) => {
      const config = files[i]!.config;
      return config?.setup ? [{ ...t, command: config.setup, limitMs: (config.timeoutMinutes ?? WORKTREE_SETUP_DEFAULT_MINUTES) * this.opts.minuteMs }] : [];
    });
    if (invalid >= 0 || !steps.length) {
      this.active.delete(id);
      const status = invalid >= 0 ? files[invalid]!.status : undefined;
      if (status?.kind === "invalid") {
        const error = `.kermanych/worktree.json: ${status.error}`;
        const repo = cross ? trees[invalid]!.name : undefined;
        this.save(id, { state: "failed", command: "", ...(repo ? { repo } : {}), startedAt, finishedAt: startedAt, exitCode: null, error });
        const ring = this.openLog(id, entry.run);
        for (const text of repo ? [`── ${repo} ──`, error] : [error]) ring.lines.push({ seq: ++this.seq, text });
      } else if (s.worktreeSetup && !only) this.save(id, undefined);
      finish();
      this.changes.next({ sessionId: id, ended: true });
      return false;
    }
    const first = steps[0]!;
    this.save(id, { state: "running", command: first.command, ...(cross ? { repo: first.name } : {}), startedAt });
    this.changes.next({ sessionId: id, ended: false });
    void this.execute(id, entry, finish, { branch: s.branch, startedAt, cross, steps });
    return true;
  }

  // The steps in order, stopping at the first that fails. The row says which one runs.
  private async execute(
    id: string,
    entry: Active,
    finish: () => void,
    run: { branch: string; startedAt: string; cross: boolean; steps: { name: string; repo: string; dir: string; command: string; limitMs: number }[] },
  ): Promise<void> {
    const ring = this.openLog(id, entry.run);
    await mkdir(this.opts.root, { recursive: true })
      .then(() => {
        if (this.logs.get(id) === ring) ring.file = createWriteStream(this.logPath(id), { flags: "w" });
      })
      .catch((err: unknown) => console.warn(`[worktree-setup] no log file for session ${id}: ${(err as Error).message}`));
    let result: WorktreeSetupRun | undefined;
    for (const step of run.steps) {
      if (entry.stopping) break;
      const repo = run.cross ? { repo: step.name } : {};
      // The row names the step that runs; the first one start() already wrote.
      if (result) {
        this.save(id, { state: "running", command: step.command, ...repo, startedAt: run.startedAt });
        this.changes.next({ sessionId: id, ended: false });
      }
      if (run.cross) this.log(id, ring, `── ${step.name} ──`);
      const env = await worktreeEnv(step.repo, step.dir, run.branch);
      if (entry.stopping) break;
      let timedOut = false;
      const proc = spawnShellStep(step.command, step.dir, env, "worktree setup", (line) => this.log(id, ring, line));
      entry.step = proc;
      const timer = setTimeout(() => {
        timedOut = true;
        void stopShellStep(proc, this.opts.killGraceMs);
      }, step.limitMs);
      await proc.exited;
      clearTimeout(timer);
      const ok = proc.code === 0;
      result = {
        state: ok ? "done" : "failed",
        command: step.command,
        ...repo,
        startedAt: run.startedAt,
        exitCode: proc.code,
        ...(timedOut ? { timedOut: true } : {}),
        ...(ok ? {} : { error: timedOut ? `did not finish within ${minutes(step.limitMs)}` : proc.reason }),
      };
      if (!ok) break;
    }
    ring.file?.end();
    ring.file = undefined;
    this.active.delete(id);
    finish();
    // A forget or a quit: the row is gone, or keeps `running` for the next start to run again.
    if (entry.stopping || !result) return;
    this.save(id, { ...result, finishedAt: new Date().toISOString() });
    this.changes.next({ sessionId: id, ended: true });
  }

  // The failure paragraph's and the notice's tail (decision 6): the run's last `n` log lines.
  async tail(id: string, n: number): Promise<string[]> {
    const ring = this.logs.get(id) ?? (await this.loadLog(id));
    return ring.lines.slice(-n).map((l) => l.text);
  }

  // GET /sessions/:id/worktree-setup/logs?since=.
  async logLines(id: string, since: number): Promise<WorktreeSetupLogs> {
    const ring = this.logs.get(id) ?? (await this.loadLog(id));
    const lines = ring.lines.filter((l) => l.seq > since);
    return { run: ring.run, lines, next: lines.at(-1)?.seq ?? since };
  }

  // The worktree is going (finish, a retired run): a run in flight stops, and the row forgets it
  // — a stage spinning for a tree that is gone would never settle.
  async stop(id: string): Promise<void> {
    const a = this.active.get(id);
    if (!a) return;
    a.stopping = true;
    if (a.step) await stopShellStep(a.step, this.opts.killGraceMs);
    await a.done;
    this.save(id, undefined);
    this.changes.next({ sessionId: id, ended: true });
  }

  // The session is gone: its run stops and its log goes.
  async forget(id: string): Promise<void> {
    await this.stop(id);
    this.logs.get(id)?.file?.end();
    this.logs.delete(id);
    await rm(this.logPath(id), { force: true }).catch(() => {});
  }

  // The sessions whose run the previous api left `running` (decision 11): run again.
  async restartInterrupted(): Promise<void> {
    for (const s of this.registry.listSessions())
      if (s.worktreeSetup?.state === "running" && s.worktreePath && !this.active.has(s.id)) await this.start(s.id);
  }

  private save(id: string, run: WorktreeSetupRun | undefined): void {
    if (!this.registry.listSessions().some((x) => x.id === id)) return;
    this.registry.setWorktreeSetup(id, run);
  }

  private logPath(id: string): string {
    return join(this.opts.root, `${id}.log`);
  }

  private openLog(id: string, run: number): LogRing {
    this.logs.get(id)?.file?.end();
    const ring: LogRing = { run, lines: [] };
    this.logs.set(id, ring);
    return ring;
  }

  // After a restart the ring is rebuilt from the file, once.
  private async loadLog(id: string): Promise<LogRing> {
    const text = await readFile(this.logPath(id), "utf8").catch(() => "");
    const existing = this.logs.get(id);
    if (existing) return existing;
    const ring: LogRing = { run: ++this.runs, lines: [] };
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const t of lines.slice(-LOG_LINES)) ring.lines.push({ seq: ++this.seq, text: t });
    this.logs.set(id, ring);
    return ring;
  }

  private log(id: string, ring: LogRing, raw: string): void {
    if (this.logs.get(id) !== ring) return;
    const text = stripAnsi(raw);
    ring.lines.push({ seq: ++this.seq, text });
    if (ring.lines.length > LOG_LINES) ring.lines.splice(0, ring.lines.length - LOG_LINES);
    ring.file?.write(`${text}\n`);
  }
}
