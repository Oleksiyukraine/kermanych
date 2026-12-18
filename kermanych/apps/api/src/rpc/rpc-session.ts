// apps/api/src/rpc/rpc-session.ts
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { LineSplitter, ChunkReassembler } from "@kermanych/core";
import type { RpcEvent, RpcExtensionUIResponse, ImageInput, ThinkingLevel, SubagentSubscriptionLevel, SubagentInfo, SubagentMessagesPage } from "@kermanych/core";
import type { AgentRuntime, HostToolContent, RpcStateData, RuntimeLaunchOpts } from "../runtime/agent-runtime";
import { MCP_TOKEN_ENV, MCP_URL_ENV, ompMcpBridgePath } from "../runtime/omp-mcp-bridge";
import { AuthFailure, authFailureCode, type AuthFailureCode } from "../runtime/auth-failure";
import { childLedger } from "../runtime/child-ledger";
import { signalGroup } from "../runtime/process-group";
import { mcpLaunchEnv } from "../mcp/mcp-files";

interface RpcResponseFrame {
  type: "response"; id?: string; command: string; success: boolean; data?: unknown; error?: string;
}

function isResponseFrame(o: unknown): o is RpcResponseFrame {
  return typeof o === "object" && o !== null && "type" in o && o.type === "response";
}

// omp RPC ImageContent: { type:"image", data:<base64>, mimeType }. Spread only when present.
function imagesFrame(images?: ImageInput[]): { images?: { type: "image"; data: string; mimeType: string }[] } {
  return images?.length
    ? { images: images.map((i) => ({ type: "image" as const, data: i.data, mimeType: i.mimeType })) }
    : {};
}

export class RpcSession implements AgentRuntime {
  private proc?: ChildProcessWithoutNullStreams;
  private splitter = new LineSplitter();
  private reassembler = new ChunkReassembler();
  private eventCbs: ((e: RpcEvent) => void)[] = [];
  private exitCbs: ((code: number | null, reason: string, cause?: AuthFailureCode) => void)[] = [];
  private pending = new Map<string, { resolve: (r: RpcResponseFrame) => void; reject: (e: Error) => void }>();
  private stderr = "";
  // Frames omp sent that we could not decode. Silent loss is the exact failure class the
  // transcript work exists to remove, so the count is kept and each loss is announced.
  droppedFrames = 0;
  private seq = 0;
  // A wall between "stop() has begun" and the child's async exit: stop() ends stdin
  // synchronously, but the process lingers until it honours EOF or the SIGTERM/SIGKILL
  // escalation fires (~up to 4s). isAlive() MUST read dead across that whole window —
  // otherwise liveOrResume's fast path hands a caller the dying child and the write to its
  // already-ended stdin vanishes, the exact silent loss the resume-on-dead contract prevents.
  private stopping = false;
  constructor(private opts: { cwd: string; addDirs?: string[]; model?: string; thinking?: ThinkingLevel; ompPath?: string; fork?: string; noTools?: boolean; tools?: string[]; noLsp?: boolean; appendSystemPrompt?: string; commandTimeoutMs?: number; configPaths?: string[]; extensionPath?: string; subagentSubscription?: SubagentSubscriptionLevel; mcp?: RuntimeLaunchOpts["mcp"]; env?: RuntimeLaunchOpts["env"]; onSpawn?: RuntimeLaunchOpts["onSpawn"]; hostTools?: RuntimeLaunchOpts["hostTools"] }) {}

  onEvent(cb: (e: RpcEvent) => void) { this.eventCbs.push(cb); }
  onExit(cb: (code: number | null, reason: string, cause?: AuthFailureCode) => void) { this.exitCbs.push(cb); }

  private write(o: unknown) { this.proc!.stdin.write(JSON.stringify(o) + "\n"); }

  async start(): Promise<void> {
    const argv = ["omp", "--mode", "rpc", "--cwd", this.opts.cwd];
    // Workspace directories beyond the cwd (docs/specs/2026-12-05-multi-repo-tasks.md): each
    // repository's worktree of a multi-repo session, whose cwd is the session folder; the
    // read-only copies of the workspace's other repositories. Launch-time only.
    for (const dir of this.opts.addDirs ?? []) argv.push("--add-dir", dir);
    // Config overlays, in order (omp accepts the flag repeated; later files win): the project's
    // skill library and the machine resource limits. Launch-time only: no RPC command can add
    // skills or change task.maxConcurrency for a running child.
    for (const path of this.opts.configPaths ?? []) argv.push("--config", path);
    // The session's trigger package (TTSR rules). Launch-time only, like --config: no RPC
    // command can register a rule with a running child.
    if (this.opts.extensionPath) argv.push("-e", this.opts.extensionPath);
    // The agent communication language directive (and any other system-prompt append). Launch-
    // time only, like --config: no RPC command rewrites a running child's system prompt.
    if (this.opts.appendSystemPrompt) argv.push("--append-system-prompt", this.opts.appendSystemPrompt);
    if (this.opts.model) argv.push("--model", this.opts.model);
    // Reasoning effort at spawn. omp keeps it as session state, so this is the opening value
    // only — `setThinkingLevel` retunes the same child later without a respawn.
    if (this.opts.thinking) argv.push("--thinking", this.opts.thinking);
    if (this.opts.fork) argv.push("--fork", this.opts.fork);
    if (this.opts.noTools) argv.push("--no-tools");
    if (this.opts.tools?.length) argv.push("--tools", this.opts.tools.join(","));
    if (this.opts.noLsp) argv.push("--no-lsp");
    if (this.opts.ompPath) argv[0] = this.opts.ompPath;
    // The MCP server rides a bridge extension (omp reads MCP only from config files); its
    // address and bearer go in the child's environment so the secret never touches disk.
    if (this.opts.mcp) argv.push("-e", await ompMcpBridgePath());
    // Under Kermanych's own keys: the variables the folder's MCP files reference, from its `.env`
    // (docs/specs/2026-11-14-project-mcp-servers.md, decision 6).
    const extra = {
      ...mcpLaunchEnv(this.opts.cwd),
      ...this.opts.env,
      ...(this.opts.mcp ? { [MCP_URL_ENV]: this.opts.mcp.url, [MCP_TOKEN_ENV]: this.opts.mcp.token } : {}),
    };
    const env: NodeJS.ProcessEnv | undefined = Object.keys(extra).length ? { ...process.env, ...extra } : undefined;
    // `detached`: the child leads its own process group, so stop()'s signals reach what it started
    // — its MCP servers, LSP, test workers — and not just omp. Killed alone, omp left them to
    // launchd, running on with nobody to stop them.
    this.proc = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "pipe", "pipe"], detached: true, ...(env ? { env } : {}) });
    // Before `ready`: omp starts its MCP servers and workers during boot, and they inherit the
    // priority only if the renice lands first. A failed spawn has no pid (the 'error' event follows).
    const pid = this.proc.pid;
    if (pid !== undefined) {
      this.opts.onSpawn?.(pid);
      // Written down until it exits, so an api that dies first leaves it for the next one to stop.
      childLedger()?.add(pid, "omp");
      this.proc.once("exit", () => childLedger()?.remove(pid));
    }
    // Persistent decoders buffer partial multibyte (UTF-8) sequences split across chunk boundaries.
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");
    this.proc.stderr.on("data", (b: Buffer) => { this.stderr = (this.stderr + errDec.write(b)).slice(-8192); });
    // Swallow post-exit stdin writes (EPIPE / write-after-end) so they never crash the process.
    this.proc.stdin.on("error", () => {});
    let ready_ = false;
    const { promise: ready, resolve } = Promise.withResolvers<void>();
    const { promise: settleBeforeReady, reject: rejectBeforeReady } = Promise.withResolvers<never>();
    // exit: normal child termination. error: spawn failure (async, no 'exit' follows) or stream error.
    this.proc.on("exit", (code) => this.failAll(new Error(this.exitMessage(code)), code, ready_, rejectBeforeReady));
    this.proc.on("error", (err) => this.failAll(err, null, ready_, rejectBeforeReady));
    const onReady = (e: RpcEvent) => {
      if (e.type !== "ready") return;
      this.write({ id: "negotiate", type: "negotiate_protocol", protocolVersion: 2 });
      // Opt into subagent forwarding right after negotiate, on the same fire-and-forget path:
      // omp defaults the subscription to "off", so without this the agent map has no source.
      // "progress" (lifecycle + coalesced progress) is enough to draw the map; the per-subagent
      // transcript is pulled on demand via get_subagent_messages, so "events" stays opt-in.
      const level = this.opts.subagentSubscription ?? "progress";
      if (level !== "off") this.write({ id: "subagent_sub", type: "set_subagent_subscription", level });
      resolve();
    };
    this.eventCbs.push(onReady);
    this.proc.stdout.on("data", (b: Buffer) => {
      for (const line of this.splitter.push(outDec.write(b))) this.handleLine(line);
    });
    await Promise.race([ready.then(() => { ready_ = true; }), settleBeforeReady]);
    await this.registerHostTools();
  }

  // Awaited, not fire-and-forget like the subscription: the first prompt follows start() at
  // once, and the agent must already see the tools in it. An omp without host tools only loses
  // them; the session itself still runs.
  private async registerHostTools(): Promise<void> {
    if (!this.opts.hostTools?.length) return;
    try {
      const r = await this.command("set_host_tools", { tools: this.opts.hostTools });
      if (!r.success) console.warn(`[rpc] set_host_tools refused: ${r.error ?? "unknown error"}`);
    } catch (err) {
      console.warn(`[rpc] set_host_tools failed: ${(err as Error).message}`);
    }
  }

  // Shared failure path for both 'exit' and 'error': reject start() if not yet ready, reject+clear all
  // outstanding command promises, then notify exit callbacks. Callers pass the live `ready_` at fire time;
  // rejectBeforeReady is a no-op once start() has already settled, so a post-ready failure only fans out.
  // A signed-out omp exits before `ready` ("No models available. Use /login…"), so the cause is
  // classified here and rides the launch rejection as `.code`.
  private failAll(e: Error, code: number | null, ready_: boolean, rejectBeforeReady: (e: Error) => void) {
    const cause = authFailureCode(e.message);
    if (!ready_) rejectBeforeReady(cause ? new AuthFailure(cause, e.message) : e);
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    this.exitCbs.forEach((cb) => cb(code, e.message, cause));
  }

  private exitMessage(code: number | null): string {
    const tail = this.stderr.trim();
    return `omp child exited (code ${code}) before completing request${tail ? `: ${tail}` : ""}`;
  }

  private handleLine(line: string) {
    let frame: unknown;
    try { frame = JSON.parse(line); } catch { return this.dropFrame(); }
    let obj: unknown;
    try { obj = this.reassembler.push(frame); } catch { return this.dropFrame(); }
    if (obj === null) return;
    if (isResponseFrame(obj) && obj.id && this.pending.has(obj.id)) {
      this.pending.get(obj.id)!.resolve(obj); this.pending.delete(obj.id);
    }
    this.eventCbs.forEach((cb) => cb(obj as RpcEvent));
  }

  // Shaped like an omp notice so the transcript reducer turns it into a visible row
  // rather than the turn simply missing output.
  private dropFrame() {
    this.droppedFrames++;
    // A chunk-sequence throw leaves the reassembler mid-sequence, so every following frame
    // would throw too — including every streaming token delta. Without this reset one loss
    // becomes one notice row and one all-sockets broadcast per frame for the rest of the session.
    this.reassembler.reset();
    this.eventCbs.forEach((cb) => cb({ type: "notice", level: "warn", message: "втрачено 1 кадр від omp", code: "frames_lost", params: { count: 1 } }));
  }

  private command(type: string, extra: Record<string, unknown> = {}, timeoutMs?: number): Promise<RpcResponseFrame> {
    const id = `req_${++this.seq}`;
    const { promise, resolve, reject } = Promise.withResolvers<RpcResponseFrame>();
    // A wedged omp child (e.g. a provider request that hung with no internal timeout) would
    // otherwise leave this pending forever, hanging every caller (the refreshState poll,
    // resume rehydrate). Reject after a bound so callers fail fast and can recover.
    const ms = timeoutMs ?? this.opts.commandTimeoutMs ?? 20000;
    const timer = setTimeout(() => {
      if (this.pending.delete(id)) reject(new Error(`omp did not respond to "${type}" within ${ms}ms`));
    }, ms);
    this.pending.set(id, {
      resolve: (r) => { clearTimeout(timer); resolve(r); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    this.write({ id, type, ...extra });
    return promise;
  }

  prompt(message: string, images?: ImageInput[]) { this.write({ id: `req_${++this.seq}`, type: "prompt", message, ...imagesFrame(images) }); }
  // A follow-up is a `prompt` with `streamingBehavior: "followUp"`: omp starts a turn when the
  // child is idle and queues the message behind the running turn otherwise. The bare
  // `follow_up` command only queues — on omp 18.8.4 an idle child never drains that queue, so a
  // message sent to a settled session sat there unanswered.
  followUp(message: string, images?: ImageInput[]) { this.write({ id: `req_${++this.seq}`, type: "prompt", message, streamingBehavior: "followUp", ...imagesFrame(images) }); }
  steer(message: string, images?: ImageInput[]) { this.write({ id: `req_${++this.seq}`, type: "steer", message, ...imagesFrame(images) }); }
  answerUi(res: RpcExtensionUIResponse) { this.write(res); }
  hostToolResult(callId: string, content: HostToolContent[], opts: { isError?: boolean; details?: unknown } = {}) {
    this.write({
      type: "host_tool_result",
      id: callId,
      result: { content, ...(opts.details !== undefined ? { details: opts.details } : {}), ...(opts.isError ? { isError: true } : {}) },
      ...(opts.isError ? { isError: true } : {}),
    });
  }
  // Ends the running turn at once: omp closes the assistant message with what it has written,
  // emits `agent_end`, and the child stays ready for the next prompt. Fire-and-forget like
  // `prompt` — the turn's own `agent_end` is the acknowledgement.
  abort() { this.write({ id: `req_${++this.seq}`, type: "abort" }); }

  async getState(): Promise<RpcStateData> {
    const r = await this.command("get_state");
    // RPC boundary: get_state data shape is the documented payload; no schema lib in project (YAGNI).
    return (r.data ?? {}) as RpcStateData;
  }

  async switchSession(sessionPath: string): Promise<void> {
    const r = await this.command("switch_session", { sessionPath });
    if (!r.success) throw new Error(r.error ?? "switch_session failed");
    // The reloaded session must still carry the host tools: registered again, idempotently.
    await this.registerHostTools();
  }

  // Retune a live child's model. Addressed by provider + id (an id can exist under two
  // providers); takes effect from the next turn, and `get_state` reports it back.
  async setModel(provider: string, modelId: string): Promise<void> {
    const r = await this.command("set_model", { provider, modelId });
    if (!r.success) throw new Error(r.error ?? "set_model failed");
  }

  // Retune a live child's reasoning effort. omp models effort as session state rather than a
  // per-prompt argument, so this is a command in its own right and takes effect from the next
  // turn on; `get_state` then reports the new level back.
  async setThinkingLevel(level: ThinkingLevel): Promise<void> {
    const r = await this.command("set_thinking_level", { level });
    if (!r.success) throw new Error(r.error ?? "set_thinking_level failed");
  }

  // Compact the live child's context in place. omp aborts any running turn first, summarizes the
  // history behind a compaction boundary, and keeps recent turns verbatim; `get_state` then
  // reports the reduced `contextUsage` back. `customInstructions` steers the summary's focus.
  async compact(customInstructions?: string): Promise<void> {
    // Compaction runs a summarization model call, which the 20s default command timeout would
    // cut short on a large context. Three minutes matches the management chat's turn budget:
    // past it the child is wedged, not working.
    const r = await this.command("compact", customInstructions ? { customInstructions } : {}, 180_000);
    if (!r.success) throw new Error(r.error ?? "compact failed");
  }

  // Word completion for the composer (omp RPC «Word prediction»): the rest of the word being
  // typed, or null. omp applies the terminal editor's gates itself and answers a request that a
  // newer one replaced with null; a refused request (the prediction daemon down or backing off)
  // is null too, as the contract asks hosts to read it. The bound covers the daemon's first
  // start, which loads its engine and can take up to about two minutes.
  async predictWord(text: string, cursor: number): Promise<string | null> {
    const r = await this.command("predict_word", { text, cursor }, 120_000);
    if (!r.success) return null;
    const suffix = (r.data as { suffix?: unknown } | undefined)?.suffix;
    return typeof suffix === "string" && suffix ? suffix : null;
  }

  // Whether the suggestion shown at `text`/`cursor` was taken; tunes the engine's learned state.
  // Fire-and-forget like `prompt`: nothing waits on its acknowledgement.
  predictWordFeedback(text: string, cursor: number, suggestion: string, accepted: boolean) {
    this.write({ id: `req_${++this.seq}`, type: "predict_word_feedback", text, cursor, suggestion, accepted });
  }

  // Drain the paged message history (used to rehydrate a resumed session's transcript).
  async getAllMessages(): Promise<unknown[]> {
    const out: unknown[] = [];
    let cursor: string | undefined;
    do {
      const r = await this.command("get_messages_page", cursor ? { cursor } : {});
      if (!r.success) break;
      const d = (r.data ?? {}) as { messages?: unknown[]; nextCursor?: string };
      if (d.messages) out.push(...d.messages);
      cursor = d.nextCursor;
    } while (cursor);
    return out;
  }

  // omp's subagent registry snapshot, sorted by index then id: the source for the agent map's
  // top-level list (one row per spawned subagent, with its status).
  async getSubagents(): Promise<SubagentInfo[]> {
    const r = await this.command("get_subagents");
    if (!r.success) throw new Error(r.error ?? "get_subagents failed");
    const d = r.data;
    if (Array.isArray(d)) return d as SubagentInfo[];
    const rows = (d as { subagents?: unknown } | undefined)?.subagents;
    return Array.isArray(rows) ? (rows as SubagentInfo[]) : [];
  }

  // One subagent's transcript, addressed by id or session file and read incrementally from
  // `fromByte`. Returns omp's converted `messages` (the messagesToTranscript seam) alongside
  // the byte cursor the next incremental read resumes from.
  async getSubagentMessages(sel: { subagentId?: string; sessionFile?: string; fromByte?: number }): Promise<SubagentMessagesPage> {
    const r = await this.command("get_subagent_messages", sel);
    if (!r.success) throw new Error(r.error ?? "get_subagent_messages failed");
    return (r.data ?? {}) as SubagentMessagesPage;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const proc = this.proc;
    if (!proc) return;
    try { proc.stdin.end(); } catch {}
    // Child already terminated (crashed, or stop() called twice) → 'close' has fired; don't await it.
    if (proc.pid === undefined || proc.exitCode !== null || proc.signalCode !== null) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    proc.once("close", () => resolve());
    // A wedged child may ignore stdin EOF — escalate to signals so stop()/restart never hangs.
    // Sent to the group: a child that needed a signal had no chance to stop its own children, and
    // a straggler still holding omp's stdout would keep 'close' from ever firing.
    const pid = proc.pid;
    const signal = (sig: NodeJS.Signals) => {
      if (proc.exitCode === null && proc.signalCode === null) signalGroup(pid, sig);
      else
        try {
          // The leader is gone: only the group id is still certainly ours.
          process.kill(-pid, sig);
        } catch {
          /* the whole group is gone */
        }
    };
    const term = setTimeout(() => signal("SIGTERM"), 1000);
    const kill = setTimeout(() => signal("SIGKILL"), 4000);
    await promise;
    clearTimeout(term);
    clearTimeout(kill);
  }

  // Whether the omp child is still running. A dead child must be resumed (respawned),
  // never written to: writes to its closed stdin raise EPIPE, which start() swallows,
  // so the message would vanish silently and the agent would appear "hung".
  isAlive(): boolean {
    return !this.stopping && !!this.proc && this.proc.exitCode === null && this.proc.signalCode === null;
  }
}
