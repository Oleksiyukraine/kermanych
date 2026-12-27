import { limitClock, limitStopOf, stripOpeningAddendum, unwrapKermanychMessage, unwrapVoiceMessage, type LimitStopMessage, type ToolLine, type TranscriptEntry } from "@kermanych/core";
import { applyToolResult, hasTurnMeta, joinResultText, pendingToolEntry, toolRowMatches, turnEntry, type SkillSource, type TurnMeta } from "./transcript-reducer";
import { resultShots, type ShotBytes } from "../shots/shot-store";

// Shape of omp's converted history messages (get_messages / get_messages_page) we map from.
export type OmpPart = {
  type: string;
  // omp's own id for a `toolCall` part; the matching `toolResult` message repeats it.
  id?: string;
  text?: string;
  thinking?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  intent?: string;
  data?: string;
  mimeType?: string;
};
export type OmpMessage = TurnMeta &
  LimitStopMessage & {
    role?: string;
    content?: OmpPart[];
    toolName?: string;
    toolCallId?: string;
    isError?: boolean;
    details?: Record<string, unknown>;
    timestamp?: number;
  };

// Entries plus the unclamped tool lines behind them, mirroring `reduceRpcEvents`: the caller
// feeds `full` into the detail cache so a rehydrated row can still be expanded, and writes
// `shots` — the images the history's tool results carried — into the session's shot folder.
export type Rehydrated = { entries: TranscriptEntry[]; full: Map<string, ToolLine[]>; shots: ShotBytes[] };

// Map omp's converted message history into transcript entries through the same reducers the
// live stream uses (`pendingToolEntry` / `applyToolResult` / `turnEntry`), so a session that
// streamed and the same session after a reload render identically. Each toolCall becomes one
// `pending` entry; the following toolResult message pairs to it on omp's own call id, and
// only falls back to the oldest pending entry of the same tool name for history that
// predates those ids — a real assistant message issues two to four parallel calls, so the
// id is what keeps each row's own stat, count and clamped detail. Reasoning parts
// ({ type:"thinking" }) map to assistant_thinking and render as a collapsed block.
// `taskOf`: a session's task, for an opening whose row is that task (stripOpeningAddendum).
export function messagesToTranscript(messages: unknown[], opts?: { skillSource?: SkillSource; taskOf?: (sessionId: string) => string | undefined }): Rehydrated {
  const entries: TranscriptEntry[] = [];
  const full = new Map<string, ToolLine[]>();
  const shots = new Map<string, ShotBytes>();
  let seq = 0;
  let clock = 0;
  // Call args per pending entry id, so the result reduction sees exactly what the live path
  // sees from `ReduceOpts.pendingArgs` — omp's history repeats them no more than its stream does.
  const pendingArgs = new Map<string, Record<string, unknown>>();
  // omp's own toolCall id -> the entry id we minted for it. Real history issues 2-4 parallel
  // calls per assistant message, and their results come back in whatever order they finished:
  // pairing on the id is the only way a row keeps its own stat, count and detail.
  const rowByCallId = new Map<string, string>();
  for (const raw of messages) {
    const m = raw as OmpMessage;
    const parts = m.content ?? [];
    // Not every omp build stamps history messages; `at` only has to keep entries ordered.
    const at = typeof m.timestamp === "number" ? m.timestamp : ++clock;
    if (m.role === "user") {
      const text = parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("");
      const images = parts
        .filter((p) => p.type === "image" && p.data)
        .map((p) => `data:${p.mimeType ?? "image/png"};base64,${p.data}`);
      // A voice message reads as the operator said it, with its mark, not under the voice note
      // the child received (docs/specs/2026-11-02-voice-conversation.md, decision 6).
      const spoken = unwrapVoiceMessage(text);
      // So does one of Kermanych's own messages: folded, without its mark
      // (docs/specs/2026-12-22-collapse-kermanych-instructions.md).
      const instruction = spoken === null ? unwrapKermanychMessage(text) : null;
      // A session's opening reads as the live row did: without the directives Kermanych put
      // behind it for the model (withOpeningAddendum).
      if (text.trim() || images.length)
        entries.push({
          kind: "user_text", id: `h${++seq}`, at, text: spoken ?? instruction ?? stripOpeningAddendum(text, opts?.taskOf),
          ...(images.length ? { images } : {}),
          ...(spoken !== null ? { via: "voice" as const } : {}),
          ...(instruction !== null ? { from: "kermanych" as const } : {}),
        });
    } else if (m.role === "assistant") {
      // The live path marks the text of a message the provider's stream cut; so does a reload.
      const cutPart = m.stopReason === "error" ? parts.findLast((p) => p.type === "text" && p.text?.trim()) : undefined;
      for (const p of parts) {
        if (p.type === "thinking" && p.thinking?.trim())
          entries.push({
            kind: "assistant_thinking", id: `h${++seq}`, at, text: p.thinking,
            // Mirrors the live path, which stamps reasoning with the closing message's duration.
            // Absent in history from an omp build that does not preserve it: then no chip time.
            ...(m.duration === undefined ? {} : { ms: m.duration }),
            ...(m.usage?.output === undefined ? {} : { tokens: m.usage.output }),
          });
        else if (p.type === "text" && p.text?.trim())
          entries.push({ kind: "assistant_text", id: `h${++seq}`, at, text: p.text, ...(p === cutPart ? { cut: true as const } : {}) });
        else if (p.type === "toolCall") {
          const id = `h${++seq}`;
          if (p.arguments) pendingArgs.set(id, p.arguments);
          if (p.id) rowByCallId.set(p.id, id);
          entries.push(pendingToolEntry(id, at, p.name ?? "?", p.arguments, p.intent, opts?.skillSource));
        }
      }
      // A no-op when omp's converted history carries no accounting — better a missing footer
      // number than a fabricated zero-cost turn.
      if (hasTurnMeta(m)) entries.push(turnEntry(`h${++seq}`, at, m));
      // «Пауза на ліміті» (docs/specs/2026-12-03-usage-limit-pause.md, decision 13): the turn the
      // plan's usage limit stopped says so, with the reset the provider named. The live log's
      // notice is the supervisor's; a wake rebuilds the log from here.
      const stop = limitStopOf(m, at);
      if (stop) {
        const time = stop.retryAfterMs === undefined ? undefined : limitClock(new Date(stop.at + stop.retryAfterMs));
        entries.push({
          kind: "notice", id: `h${++seq}`, at, level: "warn",
          ...(time === undefined
            ? { text: "Хід зупинив ліміт плану.", code: "usage_limit_reached_untimed" as const }
            : { text: `Хід зупинив ліміт плану · скидання о ${time}.`, code: "usage_limit_reached" as const, params: { time } }),
        });
      }
    } else if (m.role === "toolResult") {
      const tool = m.toolName ?? "?";
      const rowId = m.toolCallId === undefined ? undefined : rowByCallId.get(m.toolCallId);
      // FIFO by tool name is only the fallback, for history that predates the ids.
      const found =
        (rowId === undefined ? undefined : entries.find((x) => x.kind === "tool" && x.id === rowId)) ??
        entries.find((x) => x.kind === "tool" && x.status === "pending" && toolRowMatches(x.tool, tool));
      // An unmatched result (history paged mid-call) still earns its own completed row.
      const entry = found?.kind === "tool" ? found : pendingToolEntry(`h${++seq}`, at, tool, undefined);
      const args = pendingArgs.get(entry.id);
      pendingArgs.delete(entry.id);
      const images = resultShots(parts);
      for (const s of images) shots.set(s.name, s);
      const lines = applyToolResult(entry, args, m.details, joinResultText(parts), m.isError === true, images.map((s) => s.name));
      // Keyed by the id that lands on the entry, which is what GET /sessions/:id/tools/:callId asks for.
      if (lines.length) full.set(entry.id, lines);
      if (found?.kind !== "tool") entries.push(entry);
    }
  }
  return { entries, full, shots: [...shots.values()] };
}
