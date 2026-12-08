// apps/api/src/findings/finding-base-check.ts
// «Скринька знахідок» (docs/specs/2026-12-08-findings-inbox.md, decision 6): before «Посіпака»
// works a card filed from a finding, what the base branch did to the files the finding's evidence
// names since the agent reported it. The run's worktree was just forked from the base, so its
// HEAD is the base as the run sees it.
import {
  MINION_BASE_COMMITS_MAX,
  findingEvidence,
  findingEvidencePaths,
  type AgentFinding,
  type FindingBaseCheck,
  type FindingBaseCommit,
} from "@kermanych/core";
import { runGit } from "../git/run-git";

const GIT_TIMEOUT_MS = 10_000;

/**
 * The check for `finding` in the worktree `cwd`, or undefined when its evidence names no file or
 * git could not answer (the run then goes on without the line, as before this check existed).
 */
export async function findingBaseCheck(cwd: string, finding: Pick<AgentFinding, "evidence" | "sightings" | "createdAt">): Promise<FindingBaseCheck | undefined> {
  const paths = findingEvidencePaths(findingEvidence(finding));
  if (!paths.length) return undefined;
  // `--` lets a path the base no longer has (or never had) through: it simply matches nothing.
  const r = await runGit(
    cwd,
    ["log", `--max-count=${MINION_BASE_COMMITS_MAX}`, `--since=${finding.createdAt}`, "--format=%H%x09%cI%x09%s", "HEAD", "--", ...paths],
    { timeoutMs: GIT_TIMEOUT_MS },
  );
  if (!r.ok) {
    console.warn(`[findings] base check in ${cwd} failed: ${r.out.trim()}`);
    return undefined;
  }
  const commits = r.stdout
    .split("\n")
    .filter(Boolean)
    .map((line): FindingBaseCommit => {
      const [sha = "", at = "", ...subject] = line.split("\t");
      return { sha, at, subject: subject.join("\t") };
    });
  return { at: new Date().toISOString(), paths, commits };
}
