// «Посіпака» (code id `minion`, docs/specs/2026-10-23-minion-auto-run.md): an agent that, on a
// machine where its owner activated it, takes the owner's own backlog cards marked «Дозволити
// автовиконання» and runs them to a pull request with nobody watching.
//
// This module owns what the api, the UI and the agent agree on: the knobs, the verdict the agent
// reports through `report_outcome`, the result the card and the session record, and the machine
// state the UI shows. Pure, like findings.ts. The agent's editable instruction lives with the
// other agents in agents.ts; the outcome contract below is Kermanych's own and is appended after
// whatever that instruction says, so a rewritten instruction cannot break it.

import type { FindingBaseCheck, FindingKind } from "./findings";
import type { Session } from "./types";
import type { ApiErrorCode, ApiErrorParams } from "./i18n-codes";

/** How often the api asks the cloud for the next card while the minion is on. */
export const MINION_POLL_MS = 60_000;
/** Consecutive failed runs that pause the minion on this machine. */
export const MINION_FAILURE_LIMIT = 2;
/** From the spawn to the first verdict. */
export const MINION_TIME_CAP_MS = 2 * 60 * 60_000;
/**
 * The rest of the work turn from its first verdict, and each turn Kermanych starts after it: the
 * answer to «Ревізор»'s findings, the documentation, the pull request
 * (docs/specs/2026-12-31-post-verdict-time-caps.md).
 */
export const MINION_TURN_CAP_MS = 30 * 60_000;
/** After the time-cap steer, how long the agent has to report before its turn is stopped. */
export const MINION_GRACE_MS = 10 * 60_000;
/** How long a runtime preflight verdict is trusted before the next claim asks again. */
export const MINION_PREFLIGHT_TTL_MS = 5 * 60_000;
/** Minion runs at once on this machine, across all its active projects. */
export const MINION_CAP_DEFAULT = 1;
export const MINION_CAP_MAX = 8;
/** A verdict summary is a paragraph or two, not a report; longer text is cut. */
export const MINION_SUMMARY_MAX = 4000;

export const MINION_OUTCOME_TOOL = "report_outcome";

/**
 * What the agent reports through `report_outcome`. `not_needed` (decision 14): nothing to change —
 * the problem is already fixed, the card repeats another one, or the code it names is gone.
 */
export const MINION_VERDICTS = ["ready", "needs_decision", "not_needed"] as const;
export type MinionVerdict = (typeof MINION_VERDICTS)[number];
export type MinionVerdictReport = { outcome: MinionVerdict; summary: string };

/** How a minion run ended, as the card (`session_report.minion`) and the session record it. */
export const MINION_OUTCOMES = ["pr", "needs_decision", "not_needed", "failed", "stopped"] as const;
export type MinionOutcome = (typeof MINION_OUTCOMES)[number];

/**
 * Kermanych's own reasons, which the UI words. `reason` beside one carries the free text: the
 * agent's summary for its own `needs_decision` or `not_needed`, or an error message.
 * `no_changes`: a `ready` with nothing changed on the branch. `has_changes`: a `not_needed` that
 * left changes on it. `review_blocker`: the pull request is open, and «Ревізор» left a blocker
 * the run did not close (docs/specs/2026-12-22-agent-team-workflow.md, decision 9).
 * `time_cap`: no verdict within MINION_TIME_CAP_MS. `verdict_time_cap`: a verdict, and its turn
 * still running MINION_TURN_CAP_MS later. `review_time_cap`, `docs_time_cap`,
 * `pr_time_cap`: the turn after the verdict that ran past MINION_TURN_CAP_MS.
 */
export const MINION_REASON_CODES = [
  "no_outcome",
  "no_pr",
  "time_cap",
  "verdict_time_cap",
  "review_time_cap",
  "docs_time_cap",
  "pr_time_cap",
  "docs_gate",
  "session_error",
  "launch_failed",
  "no_changes",
  "has_changes",
  "review_blocker",
] as const;
export type MinionReasonCode = (typeof MINION_REASON_CODES)[number];

export type MinionResult = { outcome: MinionOutcome; code?: MinionReasonCode; reason?: string };

/**
 * The default skill with the per-kind rules for a card filed from a «Знахідка» (decision 14). The
 * supervisor pastes it into such a run's opening prompt only; skills.ts ships its default body.
 */
export const MINION_FINDINGS_SKILL = "minion-findings";

/** Why the minion is paused on this machine. */
export const MINION_PAUSE_CODES = ["operator", "failures", "signed_out"] as const;
export type MinionPauseCode = (typeof MINION_PAUSE_CODES)[number];
// `detail`: a plain sentence — the provider's sign-in code, or the last failure as older builds
// stored it. A failure is now stored structured so the UI words it in its locale: the card's
// `title`, the run's `result` (a launch that failed reads `launch_failed` with the message), and
// the launch's coded `error` when it had one.
export type MinionPause = {
  code: MinionPauseCode;
  at: string;
  detail?: string;
  title?: string;
  result?: MinionResult;
  error?: { code: ApiErrorCode; params?: ApiErrorParams };
};

/** The minion on this machine, as `GET /api/minion` and the `minion_update` event carry it. */
export type MinionState = {
  cap: number;
  /** Absent while it works. */
  pause?: MinionPause;
  /** Consecutive failed runs; reset by a PR or by the agent's own `needs_decision`. */
  failures: number;
  /** Minion sessions on this machine whose turn runs now. */
  running: number;
  /** Eligible cards seen by the last poll, including the one it may be starting. */
  waiting: number;
  /** Project ids activated on this machine. */
  projects: string[];
  lastPollAt?: string;
  /** Why the last poll could not ask the cloud (not signed in, offline). Cleared by a good poll. */
  pollError?: string;
};

function isOneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

export const isMinionOutcome = (v: unknown): v is MinionOutcome => isOneOf(MINION_OUTCOMES, v);
export const isMinionReasonCode = (v: unknown): v is MinionReasonCode => isOneOf(MINION_REASON_CODES, v);
export const isMinionPauseCode = (v: unknown): v is MinionPauseCode => isOneOf(MINION_PAUSE_CODES, v);

/** An untrusted cap (a request body, a stored row) → an integer in range, or undefined. */
export function clampMinionCap(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) return undefined;
  return Math.min(v, MINION_CAP_MAX);
}

/** `report_outcome`'s arguments → the verdict, or the reason the call is refused. */
export function validateOutcomeReport(
  v: unknown,
): { ok: true; report: MinionVerdictReport } | { ok: false; error: string } {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, error: "arguments must be an object" };
  const { outcome, summary } = v as Record<string, unknown>;
  if (!isOneOf(MINION_VERDICTS, outcome)) return { ok: false, error: `outcome must be one of: ${MINION_VERDICTS.join(", ")}` };
  if (typeof summary !== "string" || !summary.trim()) return { ok: false, error: "summary must be a non-empty string" };
  return { ok: true, report: { outcome, summary: summary.trim().slice(0, MINION_SUMMARY_MAX) } };
}

/** A stored value (jsonb any client version wrote, a registry column) → a result, or undefined. */
export function readMinionResult(v: unknown): MinionResult | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { outcome, code, reason } = v as Record<string, unknown>;
  if (!isMinionOutcome(outcome)) return undefined;
  return {
    outcome,
    ...(isMinionReasonCode(code) ? { code } : {}),
    ...(typeof reason === "string" && reason ? { reason } : {}),
  };
}

/**
 * Appended after the minion's rendered instruction — the default or any override — the way the
 * pull-request agent gets `baseSyncBlock`. Model-facing, so English, like every template.
 */
export const MINION_OUTCOME_CONTRACT = [
  "How this run ends — this step is Kermanych's own and applies whatever the instruction above says:\n",
  `- When the work is done, committed on this branch and checked, call the \`${MINION_OUTCOME_TOOL}\` tool `,
  `with \`outcome: "ready"\` and a short summary of what you changed and the decisions you took, then end `,
  "your turn. Kermanych then completes the documentation if the project requires it and has you open the ",
  "pull request.\n",
  "- When there is nothing to change — the problem is already fixed on this branch, the card repeats another ",
  "one, or the code it names is gone — change nothing, remove anything you created to check it, and call ",
  `\`${MINION_OUTCOME_TOOL}\` with \`outcome: "not_needed"\` and a summary with the evidence: \`path:line\` on `,
  "this branch, a command's output, or the card it repeats. Kermanych then closes the card. A problem you ",
  "cannot reproduce and cannot show fixed is not this case.\n",
  "- When you cannot finish without a human decision — the card contradicts the code, a product choice ",
  "that is not yours to make, missing access or data, a problem you cannot reproduce — stop. Call ",
  `\`${MINION_OUTCOME_TOOL}\` with \`outcome: "needs_decision"\` and a summary whose first sentence names `,
  "the decision needed, followed by exactly what blocks you, the evidence and what is already done, then ",
  "end your turn. Do not guess past such a blocker.\n",
  `- Call \`${MINION_OUTCOME_TOOL}\` once, as the last action of your turn. A turn that ends without it `,
  "counts as a failed run.",
].join("");

/**
 * What a minion run's pull-request title starts with, so a reviewer or a PR search tells it apart:
 * the title is the one mark every Git host shows in its PR list without labels or permissions. The
 * session's `open_pull_request` and `edit_pull_request` tools add it themselves in a minion session
 * (docs/specs/2026-12-07-git-providers.md, decision 14), whatever the instruction or the
 * repository's conventions say — no prompt rule asks the agent for it.
 */
export const MINION_PR_TITLE_PREFIX = "[Minion]";

/** `title` with the minion prefix in front, unless it already starts with it. */
export function minionPrTitle(title: string): string {
  const t = title.trim();
  return t.startsWith(MINION_PR_TITLE_PREFIX) ? t : `${MINION_PR_TITLE_PREFIX} ${t}`;
}

/**
 * Kermanych's own line in a run of a card filed from a «Знахідка», right after the card: what kind
 * of finding it is, which the description does not say. The per-kind rules follow it as the
 * `minion-findings` skill, unless a team switched that skill off.
 */
export function minionFindingLine(kind: FindingKind): string {
  return (
    `Kermanych: this card was filed from a «Знахідка» of kind \`${kind}\` — a problem another agent ` +
    "noticed outside its own task, possibly on another branch and some time ago."
  );
}

/** How many base-branch commits the base check keeps and names to the agent. */
export const MINION_BASE_COMMITS_MAX = 20;

/**
 * Kermanych's line after the kind line in a run of a finding card: what the base branch did to
 * the files the finding's evidence names since it was reported (docs/specs/2026-12-08-findings-
 * inbox.md, decision 6). Commits do not prove the problem gone, so the agent checks before it
 * works, and finishes with `not_needed` when one of them already fixed it.
 */
export function minionBaseCheckLine(check: FindingBaseCheck, reportedAt: string): string {
  const day = reportedAt.slice(0, 10);
  const files = check.paths.slice(0, 10).map((p) => `\`${p}\``).join(", ") + (check.paths.length > 10 ? ", …" : "");
  if (!check.commits.length)
    return `Kermanych checked the base branch: no commit changed the files the finding's evidence names (${files}) since it was reported on ${day}.`;
  const n = check.commits.length;
  return [
    `Kermanych checked the base branch: since the finding was reported on ${day}, ${n}${n >= MINION_BASE_COMMITS_MAX ? " or more" : ""} commit${n === 1 ? "" : "s"} changed files its evidence names (${files}):`,
    ...check.commits.map((c) => `- ${c.sha.slice(0, 10)} ${c.at.slice(0, 10)} ${c.subject}`),
    "Before you change anything, check whether the problem is still there on this branch. If one of these commits already fixed it, finish with `not_needed` and name that commit.",
  ].join("\n");
}

/** Sent into a run that reached MINION_TIME_CAP_MS without a verdict, or MINION_TURN_CAP_MS after it. */
export const MINION_TIME_CAP_PROMPT = [
  "Time is up: this unattended run has reached its limit. Stop working now. ",
  `Call \`${MINION_OUTCOME_TOOL}\` with \`outcome: "needs_decision"\` and a summary of where you stand — `,
  "what is done, what is left, and what slowed you down — then end your turn.",
].join("");

/**
 * `/minion` (docs/specs/2026-11-09-minion-takeover.md): whether a session can be handed to
 * «Посіпака» mid-way — an agent with a branch the PR turn can push, still open, and none of the
 * kinds with a protocol of their own (a «Синергія» prototype, a scheduled run) or without a PR at
 * the end (a «Розбір знахідок»). A native
 * session is refused apart, like every command: the harness owns its tools.
 */
export function minionTakeoverAllowed(
  s: Pick<Session, "kind" | "branch" | "status" | "archived" | "synergy" | "schedule" | "findingsTriage">,
): boolean {
  return s.kind === "agent" && !!s.branch && s.status !== "merged" && !s.archived && !s.synergy && !s.schedule && !s.findingsTriage;
}

/**
 * Sent into a session the operator handed to «Посіпака» with `/minion`, before
 * MINION_OUTCOME_CONTRACT. Its own text rather than the minion's card instruction: the work and
 * its scope were agreed in this conversation, so the card rules (re-check the card still applies,
 * stop before a schema or API change) would undo what the operator already decided. `note` is
 * what the operator typed after the command.
 */
export function minionTakeoverPrompt(note: string): string {
  const parting = note.trim() ? `\n\nThe operator's last words before leaving:\n${note.trim()}` : "";
  return [
    "Kermanych: the operator has handed this session to «Посіпака» (Minion), Kermanych's unattended ",
    "executor, and left. From this message on nobody is watching and nobody will answer: the ask tool is off.\n\n",
    "- Finish the task this conversation has been working on. Everything the operator already decided ",
    "or approved here stands; do not widen the scope.\n",
    "- Make the decisions that are still open yourself. If you asked something that was not answered, ",
    "answer it with the option you would recommend. Take the option that best fits the request, what ",
    "the operator said earlier in this conversation and the repository's existing patterns, and write ",
    "each choice down; if this work has a task document or plan, record the decisions there too.\n",
    "- Follow the repository's own instructions (CLAUDE.md / AGENTS.md, conventions, documentation ",
    "rules) exactly as before.\n",
    "- Stop with `needs_decision` only for what you truly cannot decide: an option that contradicts what ",
    "the operator said, missing access or data, or a destructive or irreversible step nobody approved.\n",
    "- Before you call the work done, check it: go through what was asked one point at a time, and run ",
    "the project's checks for what you changed (typecheck, tests) within the test worker limit you were given.\n",
    "- Problems you notice outside the task go to `report_finding`, not into this branch.\n",
    "- Commit on this branch as you go, but do not push and do not open the pull request yourself: ",
    "Kermanych runs that step after you report the outcome. The pull request description then lists ",
    "the decisions you took on your own under a `## Decisions` heading.",
    parting,
  ].join("");
}

/**
 * `/take` and `/deep` (docs/specs/2026-12-14-minion-needs-decision-handoff.md, decision 3): whether
 * a session can be taken back from «Посіпака» — a minion session still open.
 */
export function minionTakebackAllowed(s: Pick<Session, "minion" | "status" | "archived">): boolean {
  return s.minion === true && s.status !== "merged" && !s.archived;
}

/**
 * Sent into a «Посіпака» session the operator took back with `/take` or `/deep` (decision 5), on
 * the same conversation. The card instruction is still in the context, so the prompt says which of
 * its rules are gone. `deep`: the text is the task a deep-analysis prompt wraps (the supervisor
 * adds `deepAnalysisPrompt` and the skill), so it leaves the interview and approval to those steps.
 * `note` is what the operator typed after the command.
 */
export function minionTakebackPrompt(note: string, opts: { deep: boolean }): string {
  const words = note.trim() ? `\n\nThe operator's words:\n${note.trim()}` : "";
  return [
    "Kermanych: the operator has taken this session back from «Посіпака» (Minion), Kermanych's unattended ",
    "executor, and works on it with you from here.\n\n",
    "- The «Посіпака» rules of this run no longer apply: the smallest-change limit, stopping before a public ",
    `API or schema change, a migration or a dependency, and \`${MINION_OUTCOME_TOOL}\` — it is gone; end your `,
    "turns the ordinary way. A change the operator agrees to is in scope. Your tools for asking the operator ",
    "are back.\n",
    "- Your analysis and your work above are the starting point: build on them, do not redo the research ",
    "this conversation already has, and do not start over.\n",
    opts.deep
      ? "- Continue the task this conversation started from, following the deep-analysis steps above.\n"
      : "- A decision your report asked for is the operator's: ask it, with the options you see and your " +
        "recommendation, before you implement anything it settles — unless the operator's words below " +
        "already answer it. Then finish the task and check it the way the repository's instructions say.\n",
    "- Follow the repository's own instructions (CLAUDE.md / AGENTS.md, conventions, documentation rules) as before.",
    words,
  ].join("");
}
