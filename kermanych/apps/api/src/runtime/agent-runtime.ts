// apps/api/src/runtime/agent-runtime.ts
import type { RpcEvent, RpcExtensionUIResponse, ImageInput, ThinkingLevel, TodoPhase, SubagentSubscriptionLevel, SubagentInfo, SubagentMessagesPage, HostToolDefinition } from "@kermanych/core";
import { RpcSession } from "../rpc/rpc-session";
import type { AuthFailureCode } from "./auth-failure";

// The state contract a runtime reports through getState(), filled from omp's `get_state` frame.
export interface RpcStateData {
  // A model request or a tool runs. Also true for as long as a provider that went silent is awaited.
  isStreaming: boolean;
  isCompacting?: boolean;
  // A background job (a long `bash` omp moved to the background, an async `task`) can still wake the agent.
  hasPendingAsyncWork?: boolean;
  contextUsage?: { percent: number };
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  sessionId?: string;
  sessionFile?: string;
  todoPhases?: TodoPhase[];
}

// Normalized launch inputs. configPaths/extensionPath = config overlays + trigger package.
// `tools`/`noTools` restrict the toolset; `fork` seeds a NEW session from a prior one
// (branch/discussion); `thinking` is the opening effort.
export interface RuntimeLaunchOpts {
  cwd: string;
  // Further workspace directories beyond `cwd` (omp `--add-dir`, repeatable; omp loads each
  // one's own context files): the repositories' worktrees of a multi-repo session and the
  // read-only copies of the workspace's other repositories
  // (docs/specs/2026-12-05-multi-repo-tasks.md). Launch-time only, like `--config`.
  addDirs?: string[];
  model?: string;
  thinking?: ThinkingLevel;
  fork?: string;
  noTools?: boolean;
  tools?: string[];
  // `--no-lsp`: no LSP tools, formatting or diagnostics after an edit («Синергія»'s speed).
  noLsp?: boolean;
  // Extra text appended to the system prompt (`--append-system-prompt`). Used to inject the
  // user's agent communication language directive.
  appendSystemPrompt?: string;
  commandTimeoutMs?: number;
  // omp `--config` overlays, applied in order (later wins): the project's skill library and the
  // machine resource limits (task.maxConcurrency, bash.autoBackground.enabled). omp-only.
  configPaths?: string[];
  extensionPath?: string;
  // How much of omp's subagent activity to forward (omp defaults to "off"). Undefined lets
  // the runtime pick its own default ("progress").
  subagentSubscription?: SubagentSubscriptionLevel;
  // One HTTP MCP server whose tools the child gets beside its built-ins — the Менеджмент
  // chat's Jira tools (management-mcp.service.ts). omp reads MCP only from config files, so it
  // gets the omp-mcp-bridge.ts extension with the URL and bearer in its environment; the
  // tools appear under their bare names.
  mcp?: { name: string; url: string; token: string };
  // Extra environment merged over process.env for the child.
  env?: Record<string, string>;
  // Called synchronously once the agent process exists, with its pid, before it reports
  // ready: the supervisor renices it then, so the MCP servers and workers it starts inherit
  // the lower priority, and keeps the pid for the memory watchdog.
  onSpawn?: (pid: number) => void;
  // omp host tools (`set_host_tools`) registered at every start and after every switch_session:
  // the session's `ask_decisions` («Анкета рішень», docs/specs/2026-12-02-decision-questionnaire.md).
  // Their calls arrive as `host_tool_call` events and are answered with hostToolResult.
  hostTools?: HostToolDefinition[];
}

// The backend-neutral session surface the supervisor drives. Method names match the current
// RpcSession verbatim so the supervisor call sites are unchanged apart from the type.
export interface AgentRuntime {
  start(): Promise<void>;
  isAlive(): boolean;
  readonly droppedFrames: number;
  prompt(message: string, images?: ImageInput[]): void;
  followUp(message: string, images?: ImageInput[]): void;
  steer(message: string, images?: ImageInput[]): void;
  // End the turn in flight; the child stays up (`agent_end` follows with the partial answer).
  abort(): void;
  answerUi(res: RpcExtensionUIResponse): void;
  // Completes a pending `host_tool_call` (its `id`) with text and image content.
  hostToolResult(callId: string, content: HostToolContent[], opts?: { isError?: boolean; details?: unknown }): void;
  getState(): Promise<RpcStateData>;
  switchSession(sessionPath: string): Promise<void>;
  setModel(provider: string, modelId: string): Promise<void>;
  setThinkingLevel(level: ThinkingLevel): Promise<void>;
  // Compact the conversation context in place: omp summarizes the older history behind a
  // compaction boundary, freeing token budget while keeping recent turns verbatim.
  // `customInstructions` steers the summary's focus. Resolves once the child confirms.
  compact(customInstructions?: string): Promise<void>;
  // Composer word completion (omp RPC `predict_word`): the rest of the word at `cursor`, or null.
  predictWord(text: string, cursor: number): Promise<string | null>;
  // Whether that suggestion was taken (`predict_word_feedback`); fire-and-forget.
  predictWordFeedback(text: string, cursor: number, suggestion: string, accepted: boolean): void;
  getAllMessages(): Promise<unknown[]>;
  // omp's subagent surface: the registry snapshot the agent map lists, and one subagent's
  // transcript read incrementally.
  getSubagents(): Promise<SubagentInfo[]>;
  getSubagentMessages(sel: { subagentId?: string; sessionFile?: string; fromByte?: number }): Promise<SubagentMessagesPage>;
  stop(): Promise<void>;
  onEvent(cb: (e: RpcEvent) => void): void;
  // `cause` is the auth-failure code (auth-failure.ts) when the runtime recognised why the
  // child died — a signed-out CLI, a missing binary — so callers need not re-read `reason`.
  onExit(cb: (code: number | null, reason: string, cause?: AuthFailureCode) => void): void;
}

// One block of a host tool's result, as omp's `UserContent`.
export type HostToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export function createRuntime(opts: RuntimeLaunchOpts): AgentRuntime {
  return new RpcSession(opts);
}
