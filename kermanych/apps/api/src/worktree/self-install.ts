// apps/api/src/worktree/self-install.ts
// What an agent did instead of a worktree setup (docs/specs/2026-12-03-project-worktree-setup.md,
// decisions 7–9): the first shell command that installed the dependencies itself or borrowed
// `node_modules` from the main checkout. Both readers record it here — the managed event stream
// per finished bash row, the native session file per turn.
import { detectSelfInstall, type Session } from "@kermanych/core";
import type { RegistryService } from "../registry/registry.service";
import type { OmpMessage } from "../supervisor/messages-to-transcript";

// The shell tools of omp (`bash`), claude (`Bash`) and codex (`shell`, `exec_command`, …).
const SHELL_TOOLS: Record<string, true> = { bash: true, shell: true, exec_command: true, local_shell: true, shell_command: true };

// Only an agent session with a worktree that ran no setup, and once.
export function selfInstallEligible(s: Session): boolean {
  return s.kind === "agent" && s.worktree && !!s.worktreePath && !s.worktreeSetup && !s.selfInstall && !s.worktreeConfig;
}

// Record the first of `commands` that is one; true when the row changed.
export function recordSelfInstall(registry: RegistryService, s: Session, commands: readonly { command: string; at: number; nth: number }[]): boolean {
  if (!selfInstallEligible(s)) return false;
  const where = { rootPath: registry.listProjects().find((p) => p.id === s.projectId)?.localRepoPath ?? "", worktreePath: s.worktreePath };
  for (const c of commands) {
    const kind = detectSelfInstall(c.command, where);
    if (kind) return registry.setSelfInstall(s.id, { kind, command: c.command, nth: c.nth, at: new Date(c.at).toISOString() });
  }
  return false;
}

// A harness file's shell commands in order, numbered from 1, with their timestamps: the command
// is `command` (a string, or codex's argv list) or codex's `cmd`.
export function shellCommandsIn(messages: OmpMessage[]): { command: string; at: number; nth: number }[] {
  const out: { command: string; at: number; nth: number }[] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of m.content ?? []) {
      if (p.type !== "toolCall" || !Object.hasOwn(SHELL_TOOLS, (p.name ?? "").toLowerCase())) continue;
      const raw = p.arguments?.["command"] ?? p.arguments?.["cmd"];
      const command = Array.isArray(raw) ? raw.filter((w): w is string => typeof w === "string").join(" ") : typeof raw === "string" ? raw : "";
      if (command.trim()) out.push({ command, at: m.timestamp ?? Date.now(), nth: out.length + 1 });
    }
  }
  return out;
}
