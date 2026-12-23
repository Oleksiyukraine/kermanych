// apps/api/src/supervisor/run-state.ts
// The durable half of what the supervisor keeps in memory for an unattended run
// (docs/specs/2026-12-05-resume-agents-after-restart.md, decisions 9-10), as the registry's
// `run_state` column holds it: a «Посіпака» run's place in its protocol and its clocks, or a
// scheduled run's time cap. A session is one or the other, never both.
//
// A clock is stored as its deadline (wall-clock ms) while its timer runs, and as what was left of
// it while the plan's usage limit holds the turn. The next start turns a deadline into what was
// left when the app went down (`clockLeft`): the clock stands still while Kermanych is closed, as
// it does in a pause on the limit.
import { MINION_VERDICTS, type MinionVerdictReport } from "@kermanych/core";

export type MinionPhase = "work" | "review" | "docs" | "pr" | "idle";
const MINION_PHASES: readonly MinionPhase[] = ["work", "review", "docs", "pr", "idle"];

export type FrozenClocks = { cap?: number; grace?: number };

export type MinionRunState = {
  kind: "minion";
  phase: MinionPhase;
  verdict?: MinionVerdictReport;
  attended?: boolean;
  docsSent?: boolean;
  reviewed?: boolean;
  checkId?: string;
  capped?: boolean;
  takeover?: boolean;
  capDeadline?: number;
  graceDeadline?: number;
  frozen?: FrozenClocks;
};

export type ScheduledRunState = { kind: "schedule"; capDeadline?: number; capLeft?: number };

export type RunState = MinionRunState | ScheduledRunState;

function ms(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

// Only the keys that hold a value: JSON keeps no `undefined`, and a spread of one would.
function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// A stored value → a state, or undefined. Tolerant like every stored value: a row a newer build
// (or a hand) wrote must degrade to «nothing known», not to a run in an impossible phase.
export function readRunState(raw: string | undefined): RunState | undefined {
  if (!raw) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (o.kind === "schedule") return { kind: "schedule", ...defined({ capDeadline: ms(o.capDeadline), capLeft: ms(o.capLeft) }) };
  if (o.kind !== "minion" || !MINION_PHASES.includes(o.phase as MinionPhase)) return undefined;
  const verdict = o.verdict as Partial<MinionVerdictReport> | null | undefined;
  const frozen = typeof o.frozen === "object" && o.frozen !== null ? (o.frozen as Record<string, unknown>) : undefined;
  return {
    kind: "minion",
    phase: o.phase as MinionPhase,
    ...(verdict && MINION_VERDICTS.includes(verdict.outcome as MinionVerdictReport["outcome"]) && typeof verdict.summary === "string"
      ? { verdict: { outcome: verdict.outcome as MinionVerdictReport["outcome"], summary: verdict.summary } }
      : {}),
    ...(o.attended === true ? { attended: true } : {}),
    ...(o.docsSent === true ? { docsSent: true } : {}),
    ...(o.reviewed === true ? { reviewed: true } : {}),
    ...(typeof o.checkId === "string" && o.checkId ? { checkId: o.checkId } : {}),
    ...(o.capped === true ? { capped: true } : {}),
    ...(o.takeover === true ? { takeover: true } : {}),
    ...defined({ capDeadline: ms(o.capDeadline), graceDeadline: ms(o.graceDeadline) }),
    ...(frozen ? { frozen: defined({ cap: ms(frozen.cap), grace: ms(frozen.grace) }) } : {}),
  };
}

// What a clock had left when the app went down at `cutAt` (the session's last activity).
export function clockLeft(deadline: number | undefined, cutAt: number): number | undefined {
  return deadline === undefined ? undefined : Math.max(0, deadline - cutAt);
}
