// apps/api/src/native/native-session.service.ts
// Native sessions (docs/specs/2026-10-05-native-sessions.md): `claude` or `omp` runs as its own
// TUI in a pty inside the session's worktree, and Kermanych only OBSERVES it. Per harness this
// service owns the start/resume argv, the per-launch bearer its status hooks post back with,
// the hook → SessionStatus mapping, and the readers of the harness's own session file (usage,
// model, PR link, history). It knows nothing about SupervisorService: the supervisor routes a
// native row here and listens on `events$` to push `session_update` / `transcript_reset`.
import { Injectable, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Subject, type Subscription } from "rxjs";
import { getSessionMessages, type SessionMessage, type GetSessionMessagesOptions } from "@anthropic-ai/claude-agent-sdk";
import { ACTIVE_STATUSES, type NativeHarness, type RepoRef, type Session, type SessionStatus, type Usage } from "@kermanych/core";
import { RegistryService, type LedgerSource, type UsageHourEntry } from "../registry/registry.service";
import { TerminalService } from "../terminal/terminal.service";
import { CodedError } from "../management/coded-error";
import { claudeHistoryToOmp } from "../runtime/claude-history";
import { messagesToTranscript, type OmpMessage, type Rehydrated } from "../supervisor/messages-to-transcript";
import { allPrUrls, firstPrUrl } from "../supervisor/pr-url";
import type { GitHost } from "../git-host/git-host";
import { recordSelfInstall, selfInstallEligible, shellCommandsIn } from "../worktree/self-install";
import { claudeMcpConfigPath, claudeSettingsPath, codexConfigArgs, codexHookPath, NATIVE_TOKEN_ENV, NATIVE_URL_ENV, ompExtensionPath } from "./native-hooks";
import { BrowserMcpService } from "../browser/browser-mcp.service";
import { MCP_TOKEN_ENV, MCP_URL_ENV, ompMcpBridgePath } from "../runtime/omp-mcp-bridge";
import { mcpLaunchEnv } from "../mcp/mcp-files";
import { GitCredentialService } from "../git-account/git-credential.service";
import { originCredentialEnv } from "../git/git-credentials";
import { MachineResourcesService } from "../machine/machine-resources.service";

// `settled`: a turn just came to rest at `status` — the supervisor checks the tree for a merge
// left mid-way (docs/specs/2026-10-14-create-pr-base-sync.md, decision 6) and may call
// `markConflict`.
export type NativeEvent =
  | { type: "changed"; sessionId: string }
  | { type: "transcript"; sessionId: string; transcript: Rehydrated }
  | { type: "settled"; sessionId: string; status: SessionStatus };

// claude's switch off the alternate screen (core NativeSettings.claudeFullScreen).
export const CLAUDE_INLINE_ENV = "CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN";

// Where a native session's branch would have its pull request: the session's own repository on
// its git host. Undefined while it cannot have one: no branch of its own, the branch not on
// `origin`, no host known. SupervisorService provides it (usePrLookup).
export type NativePrHost = { host: GitHost; remote: RepoRef };
export type NativePrLookup = (s: Session) => Promise<NativePrHost | undefined>;

// A running harness as the supervisor's resident cap and idle stop weigh it. `at`: the terminal's
// last input or output, epoch ms. `viewed`: a window of the app shows the terminal now.
export type NativeResident = { id: string; at: number; inTurn: boolean; viewed: boolean };

// The live overlay the supervisor merges over a native row while its harness runs.
export type NativeLive = Pick<Session, "status" | "currentTool" | "error" | "terminalId">;

type Run = {
  terminalId?: string;
  // The harness's own pid (the pty execs it), for the memory watchdog's process tree.
  pid?: number;
  token: string;
  status: SessionStatus;
  currentTool?: string;
  error?: string;
  // «Створити ПР» was pasted: the next PR URL in the session file sets `prOpened`. `prFrom` is
  // the history length at arming, so a URL already in the conversation does not count.
  prRequested?: boolean;
  prFrom?: number;
  // «Закоміти» was pasted onto a session with a PR: the turn it starts settles on `in_review`.
  reviewPending?: boolean;
  // Whether the harness has reached its input box. Until then it may show a dialog of its own (the
  // folder's trust, new MCP servers, a login), where a paste would answer the dialog. `held`: no
  // word of it for READY_TIMEOUT_MS, so most likely it waits there on the operator.
  startup: "starting" | "held" | "ready";
  startTimer?: NodeJS.Timeout;
  // Resolves when `startup` leaves `starting`, and when the harness exits.
  started: Promise<void>;
  onStarted: () => void;
  // claude's transcript path as its hooks report it (CLAUDE_CONFIG_DIR may move it).
  transcriptPath?: string;
  // stop() was called: the harness is on its way out and takes no more input. `keepStatus`: it was
  // stopped for resting, not by the operator, so its row keeps the status it rests at.
  stopping?: boolean;
  keepStatus?: boolean;
  exited: Promise<void>;
  onExit: () => void;
};

// claude hook events / notification types that mean the harness waits on the operator.
const CLAUDE_ASKING_TOOLS: Record<string, true> = { AskUserQuestion: true, ExitPlanMode: true };
const CLAUDE_ASKING_NOTIFICATIONS: Record<string, true> = {
  permission_prompt: true,
  elicitation_dialog: true,
  elicitation_url_dialog: true,
  agent_needs_input: true,
};
// A helper prompt is pasted only into a harness that sits idle at its input box — `conflict`
// included: a turn that stopped mid-merge waits there for «Вирішити автоматично» or an answer.
const PASTE_OK: readonly SessionStatus[] = ["done", "in_review", "error", "conflict"];
// The Stop hook fires before claude flushes the turn's last transcript lines.
const CLAUDE_FLUSH_MS = 300;
// codex's ask-the-operator tool; it reaches hooks as a PreToolUse like any function tool.
const CODEX_ASK_TOOL = "request_user_input";
// codex appends its rollout asynchronously: the turn's last lines land just around `Stop`.
const CODEX_FLUSH_MS = 300;
// Bracketed paste lands as one (multi-line) message; the Enter after it submits it.
const SUBMIT_DELAY_MS = 150;
// SIGHUP first (a closed terminal window); a harness that ignores it is killed after this.
const KILL_GRACE_MS = 3000;
// How long a harness may take to reach its input box before it counts as held by a dialog.
// Measured (docs/specs/2027-01-02-native-startup-readiness.md): claude 0.4-0.5 s, omp 0.9-3.4 s.
export const READY_TIMEOUT_MS = 30_000;

export function nativeBusy(): CodedError {
  return new CodedError("native_busy", "Агент зараз працює або чекає на тебе в терміналі — дочекайся кінця ходу і спробуй ще раз.");
}

export function nativeStarting(): CodedError {
  return new CodedError("native_starting", "Термінал агента ще стартує або чекає відповіді в стартовому діалозі — відкрий його у вкладці «Лог», дай відповідь і спробуй ще раз.");
}

export function nativeUnsupported(): CodedError {
  return new CodedError("native_unsupported", "Для нативної сесії ця дія недоступна — скористайся самим агентом у терміналі.");
}

type FileUsage = { usage?: Usage; model?: string };

// claude's transcript: one API response spans several lines that repeat `message.id` and its
// `usage`, so the total keys on the id. The file carries no cost — 0, not a guess.
export function claudeFileUsage(text: string): FileUsage {
  const byId = new Map<string, Record<string, unknown>>();
  let model: string | undefined;
  for (const line of jsonLines(text)) {
    if (line.type !== "assistant") continue;
    const m = line.message as Record<string, unknown> | undefined;
    if (!m) continue;
    if (typeof m.model === "string" && m.model !== "<synthetic>") model = m.model;
    const u = m.usage as Record<string, unknown> | undefined;
    if (u && typeof m.id === "string") byId.set(m.id, u);
  }
  if (!byId.size) return { model };
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  for (const u of byId.values()) {
    usage.input += num(u.input_tokens);
    usage.output += num(u.output_tokens);
    usage.cacheRead += num(u.cache_read_input_tokens);
    usage.cacheWrite += num(u.cache_creation_input_tokens);
  }
  return { usage, model };
}

// omp's session file: every assistant `message` line carries its own turn's usage and cost.
// Every line counts, abandoned branches included: their calls were made and paid for.
export function ompFileUsage(text: string): FileUsage {
  let usage: Usage | undefined;
  let model: string | undefined;
  for (const line of jsonLines(text)) {
    if (line.type !== "message" || !line.message || typeof line.message !== "object") continue;
    const m = line.message as OmpMessage;
    if (m.role !== "assistant") continue;
    const raw = m as Record<string, unknown>;
    if (typeof raw.model === "string") model = raw.model;
    const u = raw.usage as Record<string, unknown> | undefined;
    if (!u) continue;
    usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    usage.input += num(u.input);
    usage.output += num(u.output);
    usage.cacheRead += num(u.cacheRead);
    usage.cacheWrite += num(u.cacheWrite);
    usage.cost += num((u.cost as Record<string, unknown> | undefined)?.total);
  }
  return { usage, model };
}

// omp's history: the `.message` of each `type: "message"` line is already the OmpMessage the
// transcript reducer reads. The file is a tree — every entry names its `parentId`, and a rewind,
// edit or retry starts a branch off an earlier entry — so the history is the path from omp's
// current leaf to the root, as omp itself rebuilds it: the leaf is the last entry's
// `activeLeafId` when it has one (`null`: back at the root), else that entry itself. A file with
// no entry ids (older omp) is one line of history after another.
export function ompFileMessages(text: string): OmpMessage[] {
  const lines = [...jsonLines(text)];
  const byId = new Map<string, Record<string, unknown>>();
  let leaf: string | undefined;
  for (const line of lines) {
    if (typeof line.id !== "string") continue;
    byId.set(line.id, line);
    leaf = typeof line.activeLeafId === "string" ? line.activeLeafId : line.activeLeafId === null ? undefined : line.id;
  }
  const isMessage = (line: Record<string, unknown>) => line.type === "message" && !!line.message && typeof line.message === "object";
  if (!byId.size) return lines.filter(isMessage).map((line) => line.message as OmpMessage);
  const out: OmpMessage[] = [];
  // A cycle is not a file omp writes, but a hand-edited one must not hang the read.
  const seen = new Set<string>();
  for (let id = leaf; id !== undefined && !seen.has(id); ) {
    seen.add(id);
    const line = byId.get(id);
    if (!line) break;
    if (isMessage(line)) out.push(line.message as OmpMessage);
    id = typeof line.parentId === "string" ? line.parentId : undefined;
  }
  return out.reverse();
}

// codex's rollout file (`~/.codex/sessions/…/rollout-*.jsonl`): `token_count` events carry the
// session's CUMULATIVE usage (it keeps growing across resume), so the last one is the total.
// `input_tokens` includes the cached part, split out here as omp/claude count it. No cost in
// the file (ChatGPT plan) — 0, not a guess. The model is on every `turn_context`.
export function codexFileUsage(text: string): FileUsage {
  let total: Record<string, unknown> | undefined;
  let model: string | undefined;
  for (const line of jsonLines(text)) {
    const p = line.payload as Record<string, unknown> | undefined;
    if (!p) continue;
    if (line.type === "turn_context" && typeof p.model === "string") model = p.model;
    if (line.type === "event_msg" && p.type === "token_count") {
      const info = p.info as Record<string, unknown> | null | undefined;
      if (info?.total_token_usage && typeof info.total_token_usage === "object") total = info.total_token_usage as Record<string, unknown>;
    }
  }
  if (!total) return { model };
  const cached = num(total.cached_input_tokens);
  return {
    usage: { input: Math.max(0, num(total.input_tokens) - cached), output: num(total.output_tokens), cacheRead: cached, cacheWrite: num(total.cache_write_input_tokens), cost: 0 },
    model,
  };
}

// «Аналітика» (docs/specs/2026-11-07-developer-analytics.md, decisions 5-6): the same files read
// per API call with its time, for the hourly ledger. `at` is epoch ms; a call the file does not
// date is left out — the ledger cannot place it in an hour, and a guess would be a claim.
export type UsageEvent = { at: number; model?: string; ms: number; usage: Usage };

// A line's own ISO `timestamp` (every harness writes one) as epoch ms, NaN without.
function lineTime(line: Record<string, unknown>): number {
  return typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN;
}

// claude: one call per `message.id` (its lines repeat the usage, see claudeFileUsage), dated by
// the first line of it. No cost and no duration in the file.
export function claudeFileUsageEvents(text: string): UsageEvent[] {
  const byId = new Map<string, UsageEvent>();
  for (const line of jsonLines(text)) {
    if (line.type !== "assistant") continue;
    const m = line.message as Record<string, unknown> | undefined;
    const u = m?.usage as Record<string, unknown> | undefined;
    if (!m || !u || typeof m.id !== "string") continue;
    const usage: Usage = {
      input: num(u.input_tokens),
      output: num(u.output_tokens),
      cacheRead: num(u.cache_read_input_tokens),
      cacheWrite: num(u.cache_creation_input_tokens),
      cost: 0,
    };
    const cur = byId.get(m.id);
    if (cur) cur.usage = usage;
    else {
      const at = lineTime(line);
      if (!Number.isFinite(at)) continue;
      byId.set(m.id, { at, ...(typeof m.model === "string" && m.model !== "<synthetic>" ? { model: m.model } : {}), ms: 0, usage });
    }
  }
  return [...byId.values()];
}

// omp: every assistant message is one call, with its own time (`message.timestamp`, ms — the
// line's ISO `timestamp` as a fallback), model, `duration` and cost.
export function ompFileUsageEvents(text: string): UsageEvent[] {
  const out: UsageEvent[] = [];
  for (const line of jsonLines(text)) {
    if (line.type !== "message" || !line.message || typeof line.message !== "object") continue;
    const m = line.message as Record<string, unknown>;
    if (m.role !== "assistant") continue;
    const u = m.usage as Record<string, unknown> | undefined;
    if (!u) continue;
    const at = typeof m.timestamp === "number" && Number.isFinite(m.timestamp) ? m.timestamp : lineTime(line);
    if (!Number.isFinite(at)) continue;
    out.push({
      at,
      ...(typeof m.model === "string" ? { model: m.model } : {}),
      ms: num(m.duration),
      usage: {
        input: num(u.input),
        output: num(u.output),
        cacheRead: num(u.cacheRead),
        cacheWrite: num(u.cacheWrite),
        cost: num((u.cost as Record<string, unknown> | undefined)?.total),
      },
    });
  }
  return out;
}

// codex: `token_count` totals are CUMULATIVE (see codexFileUsage), so each event's call is its
// difference from the previous total, dated by its line. codex repeats an unchanged total — no
// call then; a total that shrinks (a fresh rollout appended) counts from zero again.
export function codexFileUsageEvents(text: string): UsageEvent[] {
  const out: UsageEvent[] = [];
  let model: string | undefined;
  let prev = { input: 0, cached: 0, output: 0, cacheWrite: 0 };
  for (const line of jsonLines(text)) {
    const p = line.payload as Record<string, unknown> | undefined;
    if (!p) continue;
    if (line.type === "turn_context" && typeof p.model === "string") model = p.model;
    if (line.type !== "event_msg" || p.type !== "token_count") continue;
    const total = (p.info as Record<string, unknown> | null | undefined)?.total_token_usage as Record<string, unknown> | undefined;
    if (!total || typeof total !== "object") continue;
    const cur = { input: num(total.input_tokens), cached: num(total.cached_input_tokens), output: num(total.output_tokens), cacheWrite: num(total.cache_write_input_tokens) };
    const reset = cur.input < prev.input || cur.cached < prev.cached || cur.output < prev.output || cur.cacheWrite < prev.cacheWrite;
    const base = reset ? { input: 0, cached: 0, output: 0, cacheWrite: 0 } : prev;
    prev = cur;
    const d = { input: cur.input - base.input, cached: cur.cached - base.cached, output: cur.output - base.output, cacheWrite: cur.cacheWrite - base.cacheWrite };
    if (!d.input && !d.cached && !d.output && !d.cacheWrite) continue;
    const at = lineTime(line);
    if (!Number.isFinite(at)) continue;
    out.push({
      at,
      ...(model ? { model } : {}),
      ms: 0,
      usage: { input: Math.max(0, d.input - d.cached), output: d.output, cacheRead: d.cached, cacheWrite: d.cacheWrite, cost: 0 },
    });
  }
  return out;
}

// Each harness's per-call reader, the ledger's twin of FILE_USAGE.
export const FILE_USAGE_EVENTS: Record<NativeHarness, (text: string) => UsageEvent[]> = {
  "claude-code": claudeFileUsageEvents,
  omp: ompFileUsageEvents,
  codex: codexFileUsageEvents,
};

const HOUR_MS = 3_600_000;

// Calls → `usage_hours` entries, one per (UTC hour, model), keeping only the calls `keep` accepts
// (the live/import line at ledger_started_at, a fork's own part). `model` falls back to the
// session's, then to "unknown", like the managed live write.
export function usageHourEntries(events: UsageEvent[], keep: (at: number) => boolean, fallbackModel?: string): UsageHourEntry[] {
  const rows = new Map<string, UsageHourEntry>();
  for (const e of events) {
    if (!keep(e.at)) continue;
    const hour = new Date(Math.floor(e.at / HOUR_MS) * HOUR_MS).toISOString();
    const model = e.model ?? fallbackModel ?? "unknown";
    const key = `${hour}\u0000${model}`;
    const row = rows.get(key) ?? { hour, model, calls: 0, modelMs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    row.calls += 1;
    row.modelMs += e.ms;
    row.input += e.usage.input;
    row.output += e.usage.output;
    row.cacheRead += e.usage.cacheRead;
    row.cacheWrite += e.usage.cacheWrite;
    row.cost += e.usage.cost;
    rows.set(key, row);
  }
  return [...rows.values()];
}

// omp's `working` time rebuilt from the file (decision 6): a span runs from a user message to the
// last assistant or tool-result message before the next user message. Epoch ms; a user message
// nothing answered makes no span.
export function ompWorkingSpans(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let open: { start: number; end: number } | undefined;
  for (const line of jsonLines(text)) {
    if (line.type !== "message" || !line.message || typeof line.message !== "object") continue;
    const m = line.message as Record<string, unknown>;
    const at = typeof m.timestamp === "number" && Number.isFinite(m.timestamp) ? m.timestamp : lineTime(line);
    if (!Number.isFinite(at)) continue;
    if (m.role === "user") {
      if (open && open.end > open.start) out.push(open);
      open = { start: at, end: at };
    } else if ((m.role === "assistant" || m.role === "toolResult") && open && at > open.end) open.end = at;
  }
  if (open && open.end > open.start) out.push(open);
  return out;
}

// The time of the first file line that contains `needle` (a PR URL), as ISO — the moment the PR
// surfaced, for a session that opened it before `pr_opened_at` was kept (decision 6).
export function firstLineTimeWith(text: string, needle: string): string | undefined {
  for (const raw of text.split("\n")) {
    if (!raw.includes(needle)) continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    const m = line.message as Record<string, unknown> | undefined;
    const at = typeof m?.timestamp === "number" ? m.timestamp : lineTime(line);
    if (Number.isFinite(at)) return new Date(at).toISOString();
  }
  return undefined;
}

// Which calls of a session's file belong to which ledger writer (decision 6): live recording owns
// everything from `ledger_started_at` on, the history import everything before. A fork's file
// repeats its parent's history, so only what came after the fork's own creation is the fork's.
export function ledgerKeep(session: Pick<Session, "parentSessionId" | "createdAt">, ledgerStartedAt: string, source: LedgerSource): (at: number) => boolean {
  const line = Date.parse(ledgerStartedAt);
  const own = session.parentSessionId ? Date.parse(session.createdAt) : -Infinity;
  return source === "live" ? (at) => at >= line && at >= own : (at) => at < line && at >= own;
}

// A codex tool output: a string, or `[{type, text}]` parts.
function codexOutputText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return (raw as Array<{ text?: unknown }>).map((p) => (typeof p.text === "string" ? p.text : "")).join("");
  return "";
}

// codex's history as the OmpMessage seam the transcript reducer reads. The prompt comes from an
// `event_msg`: `user_message` (codex ≤ 0.147) or `item_completed` with a `UserMessage` item
// (0.163) — the `response_item` user messages also carry codex's injected blocks
// (`<environment_context>` …), and `developer` messages are system text. Assistant text and tool
// calls are `response_item`s; a call pairs with its output on `call_id`. Reasoning is encrypted
// and skipped.
export function codexFileMessages(text: string): OmpMessage[] {
  const out: OmpMessage[] = [];
  const toolNames = new Map<string, string>();
  for (const line of jsonLines(text)) {
    const p = line.payload as Record<string, unknown> | undefined;
    if (!p) continue;
    const at = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : NaN;
    const timestamp = Number.isFinite(at) ? { timestamp: at } : {};
    if (line.type === "event_msg") {
      let prompt: string | undefined;
      if (p.type === "user_message" && typeof p.message === "string") prompt = p.message;
      const item = p.item as { type?: unknown; content?: unknown } | undefined;
      if (p.type === "item_completed" && item?.type === "UserMessage" && Array.isArray(item.content))
        prompt = (item.content as Array<{ type?: unknown; text?: unknown }>).map((c) => (c.type === "text" && typeof c.text === "string" ? c.text : "")).join("");
      // A build writing both shapes would otherwise show the prompt twice.
      const last = out[out.length - 1];
      if (prompt?.trim() && !(last?.role === "user" && last.content?.[0]?.text === prompt))
        out.push({ role: "user", content: [{ type: "text", text: prompt }], ...timestamp });
      continue;
    }
    if (line.type !== "response_item") continue;
    const callId = typeof p.call_id === "string" ? p.call_id : "";
    if (p.type === "message" && p.role === "assistant" && Array.isArray(p.content)) {
      const parts = (p.content as Array<{ type?: unknown; text?: unknown }>)
        .filter((c) => c.type === "output_text" && typeof c.text === "string")
        .map((c) => ({ type: "text", text: c.text as string }));
      if (parts.length) out.push({ role: "assistant", content: parts, ...timestamp });
    } else if (p.type === "function_call" || p.type === "custom_tool_call") {
      const name = typeof p.name === "string" ? p.name : "?";
      toolNames.set(callId, name);
      let args: Record<string, unknown> = { input: p.input };
      if (p.type === "function_call") {
        try {
          const parsed = JSON.parse(String(p.arguments)) as unknown;
          args = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { arguments: p.arguments };
        } catch {
          args = { arguments: p.arguments };
        }
      }
      out.push({ role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }], ...timestamp });
    } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      out.push({
        role: "toolResult",
        toolCallId: callId,
        ...(toolNames.has(callId) ? { toolName: toolNames.get(callId) } : {}),
        content: [{ type: "text", text: codexOutputText(p.output) }],
        ...timestamp,
      });
    }
  }
  return out;
}

// Each harness's session-file usage reader.
const FILE_USAGE: Record<NativeHarness, (text: string) => FileUsage> = { "claude-code": claudeFileUsage, omp: ompFileUsage, codex: codexFileUsage };

// claude's project directory name for a working directory.
export function claudeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

function* jsonLines(text: string): Generator<Record<string, unknown>> {
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const v = JSON.parse(raw) as unknown;
      if (v && typeof v === "object") yield v as Record<string, unknown>;
    } catch {
      // A half-written last line (the harness is mid-append) is skipped, not fatal.
    }
  }
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

// What the row rests at once the harness is gone. A turn cut mid-way, or a session at rest without
// a PR, is `stopped`. One at rest on review stays there: its PR still waits on review and merge, and
// the board must show «На рев'ю». So does one Kermanych stopped for resting (stop, `keepStatus`).
function exitStatus(run: Run): SessionStatus {
  if (ACTIVE_STATUSES.includes(run.status)) return "stopped";
  return run.keepStatus || run.status === "in_review" ? run.status : "stopped";
}

@Injectable()
export class NativeSessionService implements OnModuleInit, OnModuleDestroy {
  readonly events$ = new Subject<NativeEvent>();
  private runs = new Map<string, Run>();
  private starting = new Map<string, Promise<void>>();
  private sub: Subscription;
  // The SDK's history reader — a test seam.
  readClaudeHistory: (sessionId: string, options?: GetSessionMessagesOptions) => Promise<SessionMessage[]> = getSessionMessages;
  // Without it only a PR opened after «Створити ПР» is seen (the supervisor hands it over; specs may not).
  private prLookup?: NativePrLookup;

  constructor(
    private registry: RegistryService,
    private terminal: TerminalService,
    @Optional() private http?: HttpAdapterHost,
    // The session browser's tools — a deliberate exception to «nothing of Kermanych enters a
    // native session» (docs/specs/2026-10-05-embedded-browser.md → Who gets the tools).
    @Optional() private browser?: BrowserMcpService,
    // The machine resource profile (docs/specs/2026-10-21-machine-resource-profile.md): native
    // claude gets its CLAUDE_CODE_* limits, and every harness the lower
    // priority. Optional so specs construct the service without it — then nothing is limited.
    @Optional() private resources?: MachineResourcesService,
    // «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md, decision 16): a project on the
    // person's connected Git account gets the asking credential helper here too. A project with
    // `GIT_TOKEN` keeps what native sessions always had: the machine's own credentials.
    @Optional() private gitCredentials?: GitCredentialService,
  ) {
    this.sub = this.terminal.events$.subscribe((e) => {
      if (e.type !== "exit") return;
      for (const [id, run] of this.runs) if (run.terminalId === e.id) this.onExit(id, run);
    });
  }

  // A native row left active by the previous api process: its pty died with that process. A row
  // holding a pending prompt is the supervisor's: it waits for an agent slot and is re-enqueued
  // there (SupervisorService.onModuleInit), so it keeps its `queued`. Any other was mid-turn when
  // the app crashed: marked like one a quit catches (onModuleDestroy), then `stopped`.
  onModuleInit(): void {
    for (const s of this.registry.listSessions()) {
      if (!s.native || s.pendingPrompt !== undefined || !ACTIVE_STATUSES.includes(s.status)) continue;
      this.registry.setTurnOpen(s.id, s.lastActivityAt ?? new Date().toISOString());
      this.registry.updateSession(s.id, { status: "stopped" });
    }
  }

  // App close: TerminalService kills every pty, and their exit events may never be processed,
  // so the rows are written here — reopening shows «Продовжити», not a stale state.
  // A harness caught mid-turn (working, or waiting on the operator inside a turn) is marked first:
  // the next start continues that turn (docs/specs/2026-12-05-resume-agents-after-restart.md,
  // decision 3). A managed row is marked while its turn runs; a native one only here, from the
  // status its hooks last reported.
  onModuleDestroy(): void {
    this.sub.unsubscribe();
    for (const [id, run] of this.runs) {
      clearTimeout(run.startTimer);
      if (ACTIVE_STATUSES.includes(run.status)) this.registry.setTurnOpen(id, this.registry.getSession(id)?.lastActivityAt ?? new Date().toISOString());
      this.persist(id, exitStatus(run));
    }
    this.runs.clear();
  }

  usePrLookup(lookup: NativePrLookup): void {
    this.prLookup = lookup;
  }

  // The TUI lives and takes input; one being stopped does not. Whether a turn runs in it: inTurn.
  isRunning(id: string): boolean {
    const run = this.runs.get(id);
    return !!run?.terminalId && !run.stopping;
  }

  // The harness has reached its input box (Run.startup).
  isReady(id: string): boolean {
    return this.runs.get(id)?.startup === "ready";
  }

  // A turn runs in the TUI, as its hooks last said: it starts with a prompt (`queued`), works, or
  // waits on the operator. codex ends some turns with no hook (codexHook): those read as running
  // until the next prompt.
  inTurn(id: string): boolean {
    const run = this.runs.get(id);
    return !!run?.terminalId && ACTIVE_STATUSES.includes(run.status);
  }

  // Resolves once no turn runs in the TUI; rejects when the harness goes away with the turn.
  async atRest(id: string): Promise<void> {
    if (!this.inTurn(id)) return;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const sub = this.events$.subscribe((e) => {
      if (e.sessionId !== id || this.inTurn(id)) return;
      sub.unsubscribe();
      if (this.runs.has(id)) resolve();
      else reject(new Error("the harness exited during its turn"));
    });
    return promise;
  }

  // Every running harness but one already being stopped.
  residents(): NativeResident[] {
    const out: NativeResident[] = [];
    for (const [id, run] of this.runs) {
      if (!run.terminalId || run.stopping) continue;
      const at = this.terminal.lastActivity(run.terminalId);
      if (at !== undefined) out.push({ id, at, inTurn: this.inTurn(id), viewed: this.terminal.viewed(run.terminalId) });
    }
    return out;
  }

  /** The sessions whose harness process is alive, one being stopped included. */
  runningIds(): string[] {
    const ids: string[] = [];
    for (const [id, run] of this.runs) if (run.terminalId) ids.push(id);
    return ids;
  }

  pid(id: string): number | undefined {
    return this.runs.get(id)?.pid;
  }

  live(id: string): NativeLive | undefined {
    const run = this.runs.get(id);
    if (!run?.terminalId) return undefined;
    return { status: run.status, currentTool: run.currentTool, error: run.error, terminalId: run.terminalId };
  }

  // Launch the harness in the session's working directory. `resume` continues the session's
  // saved conversation when one is known (a fresh start otherwise); `prompt` is submitted as
  // the harness's positional argument. A running session is left alone; one being stopped starts
  // again once it has exited.
  start(session: Session, opts: { prompt?: string; resume: boolean }): Promise<void> {
    if (this.isRunning(session.id)) return Promise.resolve();
    const inflight = this.starting.get(session.id);
    if (inflight) return inflight;
    const leaving = this.runs.get(session.id)?.exited;
    const started = leaving ? leaving.then(() => this.doStart(session, opts)) : this.doStart(session, opts);
    const p = started.finally(() => this.starting.delete(session.id));
    this.starting.set(session.id, p);
    return p;
  }

  private async doStart(session: Session, opts: { prompt?: string; resume: boolean }): Promise<void> {
    const project = this.registry.listProjects().find((p) => p.id === session.projectId);
    const cwd = session.worktreePath || project?.localRepoPath;
    if (!cwd) throw new Error("project not bound");
    const port = this.port();
    if (!port) throw new Error("the api is not listening yet");
    const token = randomBytes(24).toString("hex");
    const prompt = opts.prompt?.trim() ? opts.prompt : undefined;
    const mcp = this.browser?.bindingFor(session.id);
    const { file, args } = await this.command(session, cwd, opts.resume, prompt, mcp);
    const asks = project && mcp && this.gitCredentials ? await this.gitCredentials.askCredentials([{ project, dir: cwd }], mcp.url) : [];

    // A session stopped while it rested at `conflict` still has the merge to finish.
    const rest = this.registry.getSession(session.id)?.status === "conflict" ? "conflict" : this.settled(session.id);
    const exit = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const run: Run = {
      token,
      status: prompt ? "queued" : rest,
      // codex reports itself only with the first prompt (docs/specs/2026-10-16-native-codex.md), so
      // there is nothing to wait for.
      startup: session.runtime === "codex" ? "ready" : "starting",
      started: started.promise,
      onStarted: started.resolve,
      exited: exit.promise,
      onExit: exit.resolve,
    };
    this.runs.set(session.id, run);
    try {
      const info = this.terminal.openSession({
        sessionId: session.id,
        projectId: session.projectId,
        cwd,
        file,
        args,
        env: {
          // The variables the folder's MCP files reference, from its `.env`, under every key of
          // Kermanych's own (docs/specs/2026-11-14-project-mcp-servers.md, decision 6).
          ...mcpLaunchEnv(cwd),
          ...(asks.length ? originCredentialEnv(asks, process.env, mcp?.token) : {}),
          [NATIVE_URL_ENV]: `http://127.0.0.1:${port}/api/native/${session.id}`,
          [NATIVE_TOKEN_ENV]: token,
          // omp's bridge reads the browser server from here, and codex its bearer
          // (`bearer_token_env_var`); claude has both in its --mcp-config.
          ...(mcp && session.runtime !== "claude-code" ? { [MCP_URL_ENV]: mcp.url, [MCP_TOKEN_ENV]: mcp.token } : {}),
          // claude's subagent/background limits (CLAUDE_CODE_*).
          ...(session.runtime === "claude-code" ? this.resources?.claudeEnv() : undefined),
          // Off the alternate screen unless the operator chose claude's full-screen layout: that
          // screen keeps no scrollback, so the Лог's find would reach only the rows on screen.
          ...(session.runtime === "claude-code" && !this.registry.getNativeSettings().claudeFullScreen
            ? { [CLAUDE_INLINE_ENV]: "1" }
            : undefined),
        },
      });
      run.terminalId = info.id;
      run.pid = info.pid;
      if (run.startup === "starting") {
        run.startTimer = setTimeout(() => this.holdStart(session.id, run), READY_TIMEOUT_MS);
        run.startTimer.unref();
      }
      // Right after the spawn, so the MCP servers and tools the harness starts inherit it.
      this.resources?.renice(info.pid);
    } catch (err) {
      this.runs.delete(session.id);
      throw err;
    }
    this.persist(session.id, run.status);
    this.events$.next({ type: "changed", sessionId: session.id });
  }

  // The harness argv (docs/specs/2026-10-05-native-sessions.md → Commands,
  // docs/specs/2026-10-16-native-codex.md → D3). `--` keeps a prompt that opens with a dash, or
  // with a subcommand's name, from being read as an option. With the session browser bound,
  // claude also gets `--mcp-config <file>` — variadic, so it stays right before the `--` tail (or
  // last) and never swallows a following argument — omp a second `--hook`: the MCP bridge, which
  // reads its server from the pty env, and codex an `mcp_servers` override.
  private async command(
    session: Session,
    cwd: string,
    resume: boolean,
    prompt?: string,
    mcp?: { name: string; url: string; token: string },
  ): Promise<{ file: string; args: string[] }> {
    const tail = prompt ? ["--", prompt] : [];
    const harness: NativeHarness = session.runtime ?? "omp";
    switch (harness) {
      case "claude-code": {
        // The same «Пауза на ліміті» switch as a managed session's (docs/specs/2026-12-03-usage-limit-pause.md, decision 14).
        const settings = await claudeSettingsPath(this.registry.getLimitPauseSettings().autoResume);
        const mcpArgs = mcp ? ["--mcp-config", await claudeMcpConfigPath(session.id, mcp)] : [];
        if (resume && session.ompSessionId)
          return { file: "claude", args: ["--resume", session.ompSessionId, "--settings", settings, ...mcpArgs, ...tail] };
        // Kermanych names the transcript, so history and usage are findable before any hook.
        const uuid = randomUUID();
        this.registry.updateSession(session.id, { ompSessionId: uuid });
        return { file: "claude", args: ["--session-id", uuid, "--settings", settings, ...mcpArgs, ...tail] };
      }
      case "omp": {
        const hook = await ompExtensionPath();
        const from = resume && session.ompSessionFile ? ["--resume", session.ompSessionFile] : [];
        const bridge = mcp ? ["--hook", await ompMcpBridgePath()] : [];
        return { file: "omp", args: ["launch", ...from, "--hook", hook, ...bridge, ...tail] };
      }
      case "codex": {
        // codex mints its own session id; the hooks report it (codexHook). Options go before
        // `resume`'s positional id. The trust override needs the realpath (/private/tmp/…).
        const flags = codexConfigArgs(await realpath(cwd), await codexHookPath(), mcp);
        if (resume && session.ompSessionId) return { file: "codex", args: ["resume", ...flags, session.ompSessionId, ...tail] };
        return { file: "codex", args: [...flags, ...tail] };
      }
    }
  }

  // Kill the harness (SIGHUP, then SIGKILL past a grace period) and resolve once it exited.
  // `keepStatus`: it is stopped for resting (idle, the resident cap, an archived session), so the
  // row keeps its status; without it the row reads `stopped`.
  async stop(id: string, opts: { keepStatus?: boolean } = {}): Promise<void> {
    const run = this.runs.get(id);
    if (!run?.terminalId) return;
    const terminalId = run.terminalId;
    run.stopping = true;
    run.keepStatus = opts.keepStatus === true;
    this.terminal.kill(terminalId);
    const grace = setTimeout(() => this.terminal.kill(terminalId, "SIGKILL"), KILL_GRACE_MS);
    try {
      await run.exited;
    } finally {
      clearTimeout(grace);
    }
  }

  async restart(session: Session): Promise<void> {
    await this.stop(session.id);
    const fresh = this.registry.getSession(session.id) ?? session;
    await this.start(fresh, { resume: true });
  }

  // Hand the harness a prompt. Idle at its input box → bracketed paste (one message, newlines
  // intact) and Enter a beat later; not running, or being stopped → resumed with the prompt; still
  // starting → pasted once it is ready. Held by a dialog of its start, or starting with a prompt of
  // its own → `native_starting`; mid turn or waiting on the operator → `native_busy`. The operator
  // retries after either.
  async send(id: string, text: string): Promise<void> {
    const run = this.runs.get(id);
    if (!run?.terminalId || run.stopping) {
      const starting = this.starting.get(id);
      if (starting) {
        await starting;
        return this.send(id, text);
      }
      const session = this.registry.getSession(id);
      if (!session) throw new Error("session not found");
      await this.start(session, { prompt: text, resume: true });
      return;
    }
    if (run.startup === "starting" && PASTE_OK.includes(run.status)) {
      await run.started;
      // Not started again with the message: whoever closed the dialog or the session meant it.
      if (this.runs.get(id) !== run || run.stopping) throw new Error("the harness exited before it was ready");
    }
    if (run.startup !== "ready") throw nativeStarting();
    if (!PASTE_OK.includes(run.status)) throw nativeBusy();
    const terminalId = run.terminalId;
    this.terminal.write(terminalId, `\x1b[200~${text}\x1b[201~`);
    setTimeout(() => this.terminal.write(terminalId, "\r"), SUBMIT_DELAY_MS);
    // Busy from here, so a second helper is refused until the harness settles again.
    this.setStatus(id, run, "queued");
  }

  // Type a Kermanych message into the TUI whatever it is doing — the memory watchdog telling the
  // agent that its command was killed. Unlike send(), a running turn does not refuse it: the
  // harness queues typed input behind its turn, which is the moment the agent needs it. Nothing is
  // typed before the harness is ready: a dialog would take it.
  typeRaw(id: string, text: string): boolean {
    const terminalId = this.runs.get(id)?.terminalId;
    if (!terminalId || !this.isReady(id)) return false;
    this.terminal.write(terminalId, `\x1b[200~${text}\x1b[201~`);
    setTimeout(() => this.terminal.write(terminalId, "\r"), SUBMIT_DELAY_MS);
    return true;
  }

  // A helper prompt was just handed over: its outcome decides how the turn settles.
  async arm(id: string, kind: "pr" | "review"): Promise<void> {
    const run = this.runs.get(id);
    if (!run) return;
    if (kind === "review") {
      run.reviewPending = true;
      return;
    }
    run.prRequested = true;
    const session = this.registry.getSession(id);
    run.prFrom = session ? (await this.history(session).catch(() => [])).length : 0;
  }

  // The supervisor found the tree mid-merge right after a turn settled at `settled`: the session
  // rests at `conflict` instead — unless a new turn has already moved it.
  markConflict(id: string, settled: SessionStatus): void {
    const run = this.runs.get(id);
    if (run) {
      if (run.status === settled) this.setStatus(id, run, "conflict");
      return;
    }
    // Its TUI was stopped at rest while the tree was read: the row alone says how it rests.
    if (this.registry.getSession(id)?.status !== settled) return;
    this.persist(id, "conflict");
    this.events$.next({ type: "changed", sessionId: id });
  }

  // The merge is gone, resolved outside a turn: back to the rest state.
  resettle(id: string): void {
    const run = this.runs.get(id);
    if (run) return this.setStatus(id, run, this.settled(id));
    this.persist(id, this.settled(id));
    this.events$.next({ type: "changed", sessionId: id });
  }

  // The harness is not ready in time. One started with a prompt waits on the operator, and says so;
  // one started without rests as it did, and only refuses messages.
  private holdStart(id: string, run: Run): void {
    run.startup = "held";
    run.onStarted();
    if (run.status === "queued") this.setStatus(id, run, "waiting_input");
  }

  // The harness has reported: it is at its input box, past any dialog of its start. A prompt it was
  // started with is on its way again, until the hooks say more.
  private markReady(id: string, run: Run): void {
    if (run.startup === "ready") return;
    const held = run.startup === "held";
    run.startup = "ready";
    clearTimeout(run.startTimer);
    run.onStarted();
    if (held && run.status === "waiting_input") this.setStatus(id, run, "queued");
  }

  authorize(id: string, token: string | undefined): boolean {
    const run = this.runs.get(id);
    if (!run || !token) return false;
    const a = Buffer.from(run.token);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // A claude hook's stdin JSON. The caller has already checked the bearer.
  claudeHook(id: string, body: Record<string, unknown>): void {
    const run = this.runs.get(id);
    if (!run) return;
    if (typeof body.transcript_path === "string") run.transcriptPath = body.transcript_path;
    // `SessionStart` says it, and so does any event of a turn: each hook is a request of its own, and
    // they may arrive out of order. A notification may come from a dialog.
    if (body.hook_event_name !== "Notification") this.markReady(id, run);
    switch (body.hook_event_name) {
      case "SessionStart": {
        // `/clear` and resume can start a new session id: the next resume must continue it.
        const sid = body.session_id;
        if (typeof sid === "string" && sid) {
          const s = this.registry.getSession(id);
          if (s && s.ompSessionId !== sid) this.registry.updateSession(id, { ompSessionId: sid });
        }
        return;
      }
      case "UserPromptSubmit":
        run.error = undefined;
        this.registry.touchSession(id);
        return this.setStatus(id, run, "thinking");
      case "PreToolUse": {
        const tool = typeof body.tool_name === "string" ? body.tool_name : "";
        if (CLAUDE_ASKING_TOOLS[tool] === true) return this.setStatus(id, run, "waiting_input");
        return this.setStatus(id, run, "tool", tool || undefined);
      }
      case "PostToolUse":
        return this.setStatus(id, run, "thinking");
      case "PermissionRequest":
        return this.setStatus(id, run, "waiting_input");
      case "Notification":
        if (CLAUDE_ASKING_NOTIFICATIONS[String(body.notification_type)] === true) this.setStatus(id, run, "waiting_input");
        return;
      case "Stop":
        this.settle(id, run);
        this.afterTurn(id, CLAUDE_FLUSH_MS);
        return;
    }
  }

  // A normalized event from the omp extension (native-hooks.ts). The bearer is checked.
  ompEvent(id: string, body: Record<string, unknown>): void {
    const run = this.runs.get(id);
    if (!run) return;
    this.markReady(id, run);
    switch (body.event) {
      case "session": {
        const file = typeof body.sessionFile === "string" && body.sessionFile ? body.sessionFile : undefined;
        const sid = typeof body.sessionId === "string" && body.sessionId ? body.sessionId : undefined;
        const s = this.registry.getSession(id);
        if (s && ((file && s.ompSessionFile !== file) || (sid && s.ompSessionId !== sid)))
          this.registry.updateSession(id, { ...(file ? { ompSessionFile: file } : {}), ...(sid ? { ompSessionId: sid } : {}) });
        return;
      }
      case "working":
        run.error = undefined;
        this.registry.touchSession(id);
        return this.setStatus(id, run, "thinking");
      case "tool": {
        const tool = typeof body.toolName === "string" ? body.toolName : "";
        if (tool === "ask") return this.setStatus(id, run, "waiting_input");
        return this.setStatus(id, run, "tool", tool || undefined);
      }
      case "tool_end":
      case "unblocked":
        return this.setStatus(id, run, "thinking");
      case "blocked":
        return this.setStatus(id, run, "waiting_input");
      case "idle":
        this.settle(id, run);
        this.afterTurn(id, 0);
        return;
      case "error":
        run.error = typeof body.message === "string" && body.message ? body.message : "omp error";
        this.setStatus(id, run, "error");
        this.afterTurn(id, 0);
        return;
    }
  }

  // A codex hook's stdin JSON (docs/specs/2026-10-16-native-codex.md → D6, D7). The bearer is
  // checked. Every event carries the current session id and rollout path: `/new` and `/resume`
  // inside the TUI switch them, and «Продовжити» must continue the conversation last open.
  codexHook(id: string, body: Record<string, unknown>): void {
    const run = this.runs.get(id);
    if (!run) return;
    const sid = typeof body.session_id === "string" && body.session_id ? body.session_id : undefined;
    const file = typeof body.transcript_path === "string" && body.transcript_path ? body.transcript_path : undefined;
    if (sid || file) {
      const s = this.registry.getSession(id);
      if (s && ((sid && s.ompSessionId !== sid) || (file && s.ompSessionFile !== file)))
        this.registry.updateSession(id, { ...(sid ? { ompSessionId: sid } : {}), ...(file ? { ompSessionFile: file } : {}) });
    }
    switch (body.hook_event_name) {
      case "UserPromptSubmit":
        run.error = undefined;
        this.registry.touchSession(id);
        return this.setStatus(id, run, "thinking");
      case "PreToolUse": {
        const tool = typeof body.tool_name === "string" ? body.tool_name : "";
        if (tool === CODEX_ASK_TOOL) return this.setStatus(id, run, "waiting_input");
        return this.setStatus(id, run, "tool", tool || undefined);
      }
      case "PostToolUse":
        return this.setStatus(id, run, "thinking");
      case "PermissionRequest":
        return this.setStatus(id, run, "waiting_input");
      // Esc ends a turn without `Stop`; codex < 0.163 sends no `Interrupt` either, and a failed
      // turn has no hook at all — both stay busy until the next prompt (spec D6).
      case "Stop":
      case "Interrupt":
        this.settle(id, run);
        this.afterTurn(id, CODEX_FLUSH_MS);
        return;
    }
  }

  // The session's history from the harness's own file, as the Лог/Сесія transcript renders it.
  async transcript(session: Session): Promise<Rehydrated> {
    return messagesToTranscript(await this.history(session).catch(() => []));
  }

  private async history(session: Session): Promise<OmpMessage[]> {
    const harness: NativeHarness = session.runtime ?? "omp";
    switch (harness) {
      case "claude-code": {
        if (!session.ompSessionId) return [];
        const cwd = this.cwd(session);
        const inCwd = cwd ? await this.readClaudeHistory(session.ompSessionId, { dir: cwd }) : [];
        // Nothing under the cwd (e.g. its worktree is gone): without `dir` the SDK searches every project.
        return claudeHistoryToOmp(inCwd.length ? inCwd : await this.readClaudeHistory(session.ompSessionId));
      }
      case "omp":
        return session.ompSessionFile ? ompFileMessages(await readFile(session.ompSessionFile, "utf8")) : [];
      case "codex":
        return session.ompSessionFile ? codexFileMessages(await readFile(session.ompSessionFile, "utf8")) : [];
    }
  }

  private cwd(session: Session): string | undefined {
    return session.worktreePath || this.registry.listProjects().find((p) => p.id === session.projectId)?.localRepoPath || undefined;
  }

  // The harness's own session file of a row — managed or native (a managed row is omp, its file is
  // `ompSessionFile`). Public for the «Аналітика» history import, which reads the same files.
  sessionFilePath(session: Session, run?: { transcriptPath?: string }): string | undefined {
    if (session.runtime !== "claude-code") return session.ompSessionFile;
    if (run?.transcriptPath) return run.transcriptPath;
    const cwd = this.cwd(session);
    if (!cwd || !session.ompSessionId) return undefined;
    return join(homedir(), ".claude", "projects", claudeProjectDir(cwd), `${session.ompSessionId}.jsonl`);
  }

  // After a turn: usage (absolute), the model last used, an armed PR link, and the history.
  private afterTurn(id: string, delayMs: number): void {
    const go = () => void this.readTurn(id).catch((err: unknown) => console.warn(`[native] could not read the session file of ${id}: ${(err as Error).message}`));
    if (delayMs) setTimeout(go, delayMs);
    else go();
  }

  async readTurn(id: string): Promise<void> {
    const session = this.registry.getSession(id);
    if (!session) return;
    const run = this.runs.get(id);
    const path = this.sessionFilePath(session, run);
    if (path) {
      const text = await readFile(path, "utf8").catch(() => "");
      const harness = session.runtime ?? "omp";
      const { usage, model } = FILE_USAGE[harness](text);
      if (usage) this.registry.setUsage(id, usage);
      if (model && model !== session.model) this.registry.updateSession(id, { model });
      // The «Аналітика» ledger: this session's live hours rebuilt from the same text, absolute
      // like setUsage. Only an unreadable file is skipped — it must not wipe the rows.
      if (text) {
        const keep = ledgerKeep(session, this.registry.analyticsMeta().ledgerStartedAt, "live");
        this.registry.replaceUsageHours(id, "live", usageHourEntries(FILE_USAGE_EVENTS[harness](text), keep, model ?? session.model), harness === "omp");
      }
    }
    const messages = await this.history(session).catch(() => [] as OmpMessage[]);
    // docs/specs/2026-12-03-project-worktree-setup.md, decision 9: the harness file's shell commands
    // are checked for a self-made install like the managed stream's; the `changed` below carries it.
    if (selfInstallEligible(session)) recordSelfInstall(this.registry, session, shellCommandsIn(messages));
    const transcript = messagesToTranscript(messages);
    if (!session.prOpened) {
      const armed = run?.prRequested ? this.prUrlIn(messages.slice(run.prFrom ?? 0)) : undefined;
      const prUrl = armed ?? (await this.branchPrUrl(session, transcript));
      // The host lookup awaited: a concurrent read may have recorded the PR meanwhile.
      if (prUrl && !this.registry.getSession(id)?.prOpened) {
        this.registry.updateSession(id, { prOpened: true, prUrl, prOpenedAt: new Date().toISOString() });
        const live = this.runs.get(id);
        if (live) {
          live.prRequested = false;
          if (live.status === "done") this.setStatus(id, live, "in_review");
        } else if (this.registry.getSession(id)?.status === "done") this.persist(id, "in_review");
      }
    }
    this.events$.next({ type: "transcript", sessionId: id, transcript });
    this.events$.next({ type: "changed", sessionId: id });
  }

  // The first PR URL in the messages since «Створити ПР» was pasted, stored with `prOpened`.
  private prUrlIn(messages: OmpMessage[]): string | undefined {
    const { entries, full } = messagesToTranscript(messages);
    return firstPrUrl(entries, full);
  }

  // A PR the agent opened on its own — `gh pr create`, a skill of the repository, by hand — on
  // the session's branch, as the git host lists it: a PR URL in the text alone (another branch's,
  // somebody's «please follow …/pull/N») never counts. Only PRs opened since the session, open or
  // merged (a reused branch name's old PR, or one closed unmerged, is not this session's). The
  // one the conversation names wins, then an open one. A host failure is no PR this turn.
  private async branchPrUrl(session: Session, transcript: Rehydrated): Promise<string | undefined> {
    if (!this.prLookup || !session.branch) return undefined;
    const at = await this.prLookup(session).catch(() => undefined);
    if (!at) return undefined;
    const since = Date.parse(session.createdAt);
    const pulls = (await at.host.pullsByBranch(at.remote, session.branch, "all").catch(() => [])).filter(
      (p) => p.headBranch === session.branch && p.state !== "closed" && Date.parse(p.createdAt) >= since,
    );
    if (!pulls.length) return undefined;
    const named = new Set(allPrUrls(transcript.entries, transcript.full).map((u) => u.toLowerCase()));
    return (pulls.find((p) => named.has(p.url.toLowerCase())) ?? pulls.find((p) => p.state === "open") ?? pulls[0]!).url;
  }

  // The rest state after a turn: on review when the branch has a PR or a «Закоміти» landed.
  private settle(id: string, run: Run): void {
    const status = run.reviewPending ? "in_review" : this.settled(id);
    run.reviewPending = false;
    this.setStatus(id, run, status);
    this.events$.next({ type: "settled", sessionId: id, status });
  }

  private settled(id: string): SessionStatus {
    return this.registry.getSession(id)?.prOpened ? "in_review" : "done";
  }

  private setStatus(id: string, run: Run, status: SessionStatus, currentTool?: string): void {
    if (run.status === status && run.currentTool === currentTool) return;
    const persist = run.status !== status;
    run.status = status;
    run.currentTool = currentTool;
    if (status !== "error") run.error = undefined;
    if (persist) this.persist(id, status);
    this.events$.next({ type: "changed", sessionId: id });
  }

  private persist(id: string, status: SessionStatus): void {
    try {
      this.registry.updateSession(id, { status });
    } catch {
      // The row was deleted while its harness was still reporting.
    }
  }

  private onExit(id: string, run: Run): void {
    this.runs.delete(id);
    clearTimeout(run.startTimer);
    this.persist(id, exitStatus(run));
    run.onExit();
    run.onStarted();
    this.events$.next({ type: "changed", sessionId: id });
  }

  private port(): number | undefined {
    const address = this.http?.httpAdapter?.getHttpServer()?.address() as { port?: number } | string | null | undefined;
    return address && typeof address === "object" ? address.port : undefined;
  }
}
