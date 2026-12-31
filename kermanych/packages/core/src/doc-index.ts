// When the cloud documentation index refreshes by itself, and what the api says about it
// (docs/specs/2026-12-31-docs-index-on-demand-refresh.md). The index is shared by the whole
// team and written from one machine's checkout, so an automatic refresh asks for a reason (someone
// searches the project) and for a checkout that is not older than the index's source.

// A project searched within this many days is refreshed after every Pull.
export const DOC_SEARCH_RECENT_DAYS = 30;
// A search starts at most one refresh of a project in this time, on one machine.
export const DOC_SEARCH_REFRESH_INTERVAL_MS = 10 * 60_000;

// Whether a Pull refreshes the index, and why:
//   • "searched" — someone searched the project within DOC_SEARCH_RECENT_DAYS;
//   • "slack"    — this machine answers Slack for the project's workspace, and there is an index;
//   • "unknown"  — the searches could not be read, so the Pull refreshes to be safe;
//   • "unused"   — none of these: the Pull leaves the index alone.
export type DocPullRule = "searched" | "slack" | "unknown" | "unused";

// Why this checkout must not write the shared index by itself:
//   • "branch" — it is not on the project's default branch (`branch` is "" on a detached HEAD);
//   • "behind" — it lacks `commits` commits of `base`, so a teammate may have indexed newer files.
//     Holds back only a refresh started by a search: a Pull has just brought the commits.
export type DocIndexHold =
  | { kind: "branch"; branch: string; base: string }
  | { kind: "behind"; base: string; commits: number };

// The answer to «a search is about to run»: the refresh, if any, goes on in the background.
export type DocSearchRefresh = {
  // The project had an index when the search came.
  indexed: boolean;
  // Files the index would write or delete to match the checkout.
  behind: number;
  // A run is going now, started by this search or before it.
  updating: boolean;
  hold?: DocIndexHold;
};

// The index block of «Документація».
export type DocIndexStatus = {
  fileCount: number;
  lastIndexedAt: string | null;
  behind: number;
  updating: boolean;
  // null: the searches could not be read.
  usage: { count: number; lastSearchedAt: string | null } | null;
  afterPull: DocPullRule;
  hold?: DocIndexHold;
};
