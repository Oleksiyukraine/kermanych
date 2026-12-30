// «Розслідування» (docs/specs/2026-12-14-investigation-card.md): a card that asks what happened to a
// concrete record or incident on a running environment. Its session reads the project's checkout
// as it is (no worktree, no branch), reaches the data through the repository's MCP servers, and
// answers with a conclusion of fixed sections. This module owns the card's mark, the texts the
// launch builds, and the access gate's verdict. Pure: no fs, no git.

import type { McpCheckResult, McpRejectedToken } from "./mcp";
import type { ResearchProject } from "./research";

// Decision 15: the card is marked by the existing text column `tasks.kind`; no migration.
export const INVESTIGATION_CARD_KIND = "investigation";

// Decision 11: the method lives in this default skill, resolved by name, so a repository, project
// or workspace skill of the same name wins. Every investigation launch pastes it.
export const INVESTIGATION_SKILL = "investigation";

export function isInvestigationCard(task: { kind?: string } | undefined): boolean {
  return task?.kind === INVESTIGATION_CARD_KIND;
}

/** Where the checkout stands against the base the environment runs (decision 3), from local git. */
export type CheckoutState = {
  /** The branch the checkout is on; absent on a detached HEAD. */
  branch?: string;
  /** The short commit the checkout is at. */
  sha: string;
  /** The base the environment deploys (the project's default branch); absent when unknown. */
  base?: string;
  /** The ref compared with: `origin/<base>` or the local `<base>` when origin has none. */
  ref?: string;
  behind: number;
  ahead: number;
};

/**
 * The checkout's drift in one sentence for the agent (decision 3). The form says the same in its
 * own words; this is the English text the instruction carries.
 */
export function checkoutLine(c: CheckoutState): string {
  const at = `${c.branch ? `branch \`${c.branch}\`` : "a detached HEAD"} at \`${c.sha}\``;
  if (!c.ref) return `The project's checkout is on ${at}; the base branch the environment runs is unknown.`;
  if (!c.behind && !c.ahead) return `The project's checkout is on ${at}, level with \`${c.ref}\` as of the last fetch.`;
  const drift = [c.behind ? `${c.behind} commit(s) behind` : "", c.ahead ? `${c.ahead} commit(s) ahead of` : ""].filter(Boolean).join(" and ");
  return `The project's checkout is on ${at}, ${drift} \`${c.ref}\` as of the last fetch: the code you read may differ from what the environment runs.`;
}

/** One MCP server the operator ticked in «Доступ до даних», with the tools its check listed. */
export type InvestigationServer = { name: string; tools: readonly string[] };

/** The `investigator` instruction's holes (decision 11). */
export function investigationHoles(task: string, servers: readonly InvestigationServer[], checkout: CheckoutState | undefined): Record<string, string> {
  return {
    task,
    servers: servers.length
      ? servers.map((s) => `- \`${s.name}\`${s.tools.length ? `: ${s.tools.join(", ")}` : ""}`).join("\n")
      : "- none were checked for this launch",
    checkout: checkout ? checkoutLine(checkout) : "The project's checkout state could not be read.",
  };
}

/** Why a ticked server blocks the launch (decision 6), or undefined when its check passed. */
export type GateRefusal = { name: string; error: string; auth?: true; token?: McpRejectedToken };

/**
 * The gate's verdict over the ticked servers' check results (decision 6): every ticked server
 * must answer. An empty selection refuses too — a repository with no server cannot host an
 * investigation (decision 7), and unticking everything is the same case.
 */
export function gateRefusals(ticked: readonly string[], results: Readonly<Record<string, McpCheckResult | undefined>>): GateRefusal[] {
  return ticked.flatMap((name) => {
    const r = results[name];
    if (!r) return [{ name, error: "not checked" }];
    if (r.ok) return [];
    return [{ name, error: r.error, ...(r.auth ? { auth: true as const } : {}), ...(r.token ? { token: r.token } : {}) }];
  });
}

// The system append of an investigation session: its role and rules, and the workspace's other
// bound projects it may read (decision 7) — the same list «Дослідження» gets. Rides every spawn and
// wake, so the role survives resumes and `/compact`.
export function investigationAppend(own: ResearchProject, others: readonly ResearchProject[]): string {
  const lines = [
    `This conversation is «Розслідування» (an investigation) in the project «${own.name}», whose repository is at \`${own.localRepoPath}\` (your working directory).`,
    "You find out what happened to a concrete record or incident on a running environment, from its data (the MCP servers of this repository) and the code. You read; you never change anything.",
  ];
  if (others.length)
    lines.push(
      "You may also read the code of these other projects of the same workspace, by their absolute paths:",
      ...others.map((p) => `- «${p.name}»: \`${p.localRepoPath}\``),
    );
  lines.push(
    "You have no tools that change files, and none should be attempted. Never write to a database, a queue, a bucket or any other data source through an MCP tool, even when the tool allows it: run only reads.",
    "When the operator wants the cause fixed, they press «Виправити»: this same conversation continues on a branch with the full toolset. Do not start fixing here.",
  );
  return lines.join("\n");
}

// «Знахідка» (decision 9): what the button sends the agent. Kermanych's text, not an editable
// instruction: it only routes the conclusion already in the conversation to the finding tool.
export const INVESTIGATION_FINDING_ASK =
  "File the conclusion of this investigation as a finding with `report_finding`, now, without asking. " +
  "Kind from the verdict: a bug → `bug`; a data problem → `tech-debt`; expected behaviour that surprised people → `docs` when the documentation or the UI misleads. " +
  "Title: the problem in one line. Context: the timeline and the cause with its `path:line`. Evidence: the queries and log lines you quoted. " +
  "Acceptance criteria: what must be true once it is fixed. Leave out personal data. Then answer in one line with what you filed.";
