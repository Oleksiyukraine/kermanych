// The command-line tools Kermanych runs from the machine's PATH, and how to install each
// (docs/specs/2026-12-31-first-run-diagnostics.md). Kermanych installs nothing itself: it names
// the command. The commands live here and nowhere else — the provider gate, the top-bar pill and
// the error messages of every locale read them. A leaf module: «Пульт» imports it by itself.
import type { AgentProvider } from "./runtime";

export const MACHINE_TOOLS = ["git", "omp", "claude", "codex"] as const;
export type MachineTool = (typeof MACHINE_TOOLS)[number];

export type ToolInstall = { command: string; url: string };

// Each command is the first one its tool's own page offers for macOS and Linux.
const INSTALL: Record<MachineTool, ToolInstall> = {
  git: { command: "xcode-select --install", url: "https://git-scm.com/install/mac" },
  omp: { command: "curl -fsSL https://omp.sh/install | sh", url: "https://omp.sh/docs/install" },
  claude: { command: "curl -fsSL https://claude.ai/install.sh | bash", url: "https://code.claude.com/docs/en/setup" },
  codex: { command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh", url: "https://developers.openai.com/codex/cli" },
};
// Debian and Ubuntu; the page lists the other distributions.
const GIT_LINUX: ToolInstall = { command: "sudo apt-get install git", url: "https://git-scm.com/install/linux" };

/** How to install `tool` on `platform` (a `process.platform` value). Only git differs by platform. */
export function toolInstall(tool: MachineTool, platform = "darwin"): ToolInstall {
  return tool === "git" && platform === "linux" ? GIT_LINUX : INSTALL[tool];
}

/** One tool on this machine: found (with its version, when it told one), or how to install it. */
export type FoundTool = { tool: MachineTool; found: true; version?: string };
export type MissingTool = { tool: MachineTool; found: false; install: ToolInstall };
export type ToolStatus = FoundTool | MissingTool;

/** `GET /account/runtime/check`: whether omp answers and is signed in, and which tools are there. */
export type RuntimeReport = { ok: boolean; code?: string; reason?: string; tools: ToolStatus[] };

/**
 * What a provider needs. git and omp whatever the choice: sessions live in worktrees, and
 * Kermanych's own AI functions run on omp. A native provider adds its own harness.
 */
export function providerTools(provider: AgentProvider | null | undefined): MachineTool[] {
  if (provider === "claude-code") return ["git", "omp", "claude"];
  if (provider === "codex") return ["git", "omp", "codex"];
  return ["git", "omp"];
}
