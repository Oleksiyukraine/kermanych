// apps/api/src/runtime/shell-step.ts
// One shell command run the way Kermanych runs a repository's own commands: the live preview's
// steps (preview/preview.service.ts) and the worktree's setup and teardown
// (worktree/worktree-setup.service.ts, docs/specs/2026-12-02-worktree-setup.md).
//
// `sh -c` in its own process group (`detached`), so a stop reaches the whole tree (sh → pnpm →
// vite), not just the shell. Written to the child ledger while it runs: an api that dies first
// leaves the group to the next api's sweep instead of to nobody (runtime/child-ledger.ts).
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { childLedger } from "./child-ledger";

export type ShellStep = {
  child: ChildProcess;
  // Resolves once the process ended and its output is read (or 200 ms after its exit, when a
  // grandchild keeps the pipes open).
  exited: Promise<void>;
  done: boolean;
  // Why it ended: "exited with code 1", "was killed by SIGTERM", "could not start: …".
  reason: string;
  code: number | null;
  signal: string | null;
};

// `onLine` gets every output line (stdout and stderr, raw); `onEnd` runs once when it ended.
export function spawnShellStep(
  command: string,
  cwd: string,
  env: Record<string, string>,
  label: string,
  onLine: (line: string) => void,
  onEnd?: (step: ShellStep) => void,
): ShellStep {
  const child = spawn("sh", ["-c", command], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const pid = child.pid;
  if (pid !== undefined) {
    childLedger()?.add(pid, label);
    child.once("exit", () => childLedger()?.remove(pid));
  }
  const { promise: exited, resolve } = Promise.withResolvers<void>();
  const step: ShellStep = { child, exited, done: false, reason: "", code: null, signal: null };
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    stream.setEncoding("utf8");
    let partial = "";
    stream.on("data", (chunk: string) => {
      const parts = (partial + chunk).split(/\r\n|\n|\r/);
      partial = parts.pop() ?? "";
      for (const line of parts) onLine(line);
    });
    stream.on("end", () => {
      if (partial) onLine(partial);
      partial = "";
    });
  }
  const end = (code: number | null, signal: string | null, reason: string) => {
    if (step.done) return;
    step.done = true;
    step.code = code;
    step.signal = signal;
    step.reason = reason;
    resolve();
    onEnd?.(step);
  };
  child.once("error", (err) => end(null, null, `could not start: ${err.message}`));
  // The last output may still be in the pipes at `exit`: wait for `close`, but not on a
  // grandchild that keeps them open.
  child.once("exit", (code, signal) => {
    const settle = () => end(code, signal, code !== null ? `exited with code ${code}` : `was killed by ${signal}`);
    const t = setTimeout(settle, 200);
    child.once("close", () => {
      clearTimeout(t);
      settle();
    });
  });
  return step;
}

// `signal` 0 only asks whether any member of the group is left.
export function signalStepGroup(child: ChildProcess, signal: NodeJS.Signals | 0): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, signal); // negative pid → the whole process group
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// The whole group, not only its leader: `sh` may die of the SIGTERM while the dev server under
// it ignores it, and an exited leader may leave workers behind. SIGKILL after `graceMs`.
// Resolves when the group is gone: a killed member may hold its port for a moment after the
// signal, and `exited` speaks only for the leader. The wait is bounded, because where PID 1
// reaps no orphans (a container without an init) a dead member stays in the group.
export async function stopShellStep(p: ShellStep, graceMs: number): Promise<void> {
  signalStepGroup(p.child, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (signalStepGroup(p.child, 0) && Date.now() < deadline) await sleep(50);
  if (signalStepGroup(p.child, "SIGKILL")) {
    const killed = Date.now() + 1_000;
    while (signalStepGroup(p.child, 0) && Date.now() < killed) await sleep(10);
  }
  if (!p.done) await p.exited;
}

// Colours and cursor moves of tools' output: CSI, OSC, and the two-byte escapes.
const ANSI_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export function stripAnsi(raw: string): string {
  return raw.replace(ANSI_RE, "");
}

export function minutes(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`;
}
