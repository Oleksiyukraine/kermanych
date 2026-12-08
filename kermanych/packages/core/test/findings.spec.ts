import { describe, expect, it } from "vitest";
import { FINDING_TITLE_MAX, findingEvidence, findingEvidencePaths, findingIssueTypeName, findingMatches, findingSeenBy, findingSimilarity, renderFindingDescription, similarFindings, validateFindingReport } from "../src/findings";
import { MINION_BASE_COMMITS_MAX, minionBaseCheckLine } from "../src/minion";

const good = {
  title: "Session deletion leaves its preview port bound",
  kind: "bug",
  context: "Deleting a session does not stop its preview, so the port stays taken until restart.",
  evidence: ["apps/api/src/supervisor/supervisor.service.ts:1869", "  apps/api/src/preview/preview.service.ts:40 ", ""],
  acceptanceCriteria: ["Deleting a session frees its preview port", "Deleting a session frees its preview port"],
};

describe("validateFindingReport", () => {
  it("accepts a complete report, trimming and de-duplicating its lists", () => {
    const r = validateFindingReport({ ...good, suggestedFix: "  call preview.stop() in deleteSession " });
    expect(r).toEqual({
      ok: true,
      report: {
        title: good.title,
        kind: "bug",
        context: good.context,
        evidence: ["apps/api/src/supervisor/supervisor.service.ts:1869", "apps/api/src/preview/preview.service.ts:40"],
        acceptanceCriteria: ["Deleting a session frees its preview port"],
        suggestedFix: "call preview.stop() in deleteSession",
      },
    });
  });

  it("names the first missing or malformed field", () => {
    const err = (v: unknown) => {
      const r = validateFindingReport(v);
      if (r.ok) throw new Error("expected a refusal");
      return r.error;
    };
    expect(err(null)).toMatch(/object/);
    expect(err({ ...good, title: "  " })).toMatch(/`title` is required/);
    expect(err({ ...good, title: "a\nb" })).toMatch(/one line/);
    expect(err({ ...good, title: "x".repeat(FINDING_TITLE_MAX + 1) })).toMatch(/at most 120/);
    expect(err({ ...good, kind: "style" })).toMatch(/bug, security, tech-debt, docs/);
    expect(err({ ...good, context: "" })).toMatch(/`context`/);
    expect(err({ ...good, evidence: ["", " "] })).toMatch(/`evidence`/);
    expect(err({ ...good, evidence: "file.ts:1" })).toMatch(/`evidence`/);
    expect(err({ ...good, acceptanceCriteria: [] })).toMatch(/`acceptanceCriteria`/);
    expect(err({ ...good, suggestedFix: 3 })).toMatch(/`suggestedFix`/);
  });

  it("accepts a title of exactly the limit", () => {
    expect(validateFindingReport({ ...good, title: "x".repeat(FINDING_TITLE_MAX) }).ok).toBe(true);
  });
});

describe("renderFindingDescription", () => {
  const origin = { project: "kermanych", branch: "feature/x", session: "fix login" };

  it("renders the ticket sections, evidence, the fix and the origin, in that order", () => {
    const r = validateFindingReport({ ...good, suggestedFix: "Stop it." });
    if (!r.ok) throw new Error(r.error);
    const md = renderFindingDescription(r.report, origin);
    const order = ["## Context", "## Acceptance criteria", "- [ ] Deleting a session", "## Evidence", "## Suggested fix", "Reported by a Kermanych agent"];
    const at = order.map((s) => md.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(md).toContain("- `apps/api/src/preview/preview.service.ts:40`");
    expect(md).toContain("branch `feature/x`");
  });

  it("omits Suggested fix when there is none and keeps backticks from breaking evidence code spans", () => {
    const r = validateFindingReport({ ...good, evidence: ["run `pnpm test`"] });
    if (!r.ok) throw new Error(r.error);
    const md = renderFindingDescription(r.report, origin);
    expect(md).not.toContain("## Suggested fix");
    expect(md).toContain("- `run 'pnpm test'`");
  });
});

describe("findingIssueTypeName", () => {
  it("files bugs and vulnerabilities as Bug, everything else as Task", () => {
    expect(findingIssueTypeName("bug")).toBe("Bug");
    expect(findingIssueTypeName("security")).toBe("Bug");
    expect(findingIssueTypeName("tech-debt")).toBe("Task");
    expect(findingIssueTypeName("docs")).toBe("Task");
  });
});

describe("similar findings (docs/specs/2026-12-08-findings-inbox.md, decision 4)", () => {
  const f = (title: string, evidence: string[] = []) => ({ title, evidence });

  it("matches the same problem reported in other words, across languages' inflections and roots", () => {
    // Real repeats from one machine's findings: a flaky spec reported five times in a day.
    expect(
      findingSimilarity(
        f("rpc-session.compact.spec.ts fails on main: unexpected subagent_sub frame before compact", ["apps/api/test/rpc-session.compact.spec.ts:88"]),
        f("api tests: rpc-session.compact.spec fails — subagent_sub frame sent before compact", ["kermanych/apps/api/test/rpc-session.compact.spec.ts:91"]),
      ),
    ).toBeGreaterThan(0);
    expect(findingSimilarity(f("Галерея кіту: рядок kit.gallery.userTitle з «@» ламає компіляцію"), f("Kit-галерея: рядок `kit.gallery.userTitle` з «@» ламає компіляцію vue-i18n"))).toBeGreaterThan(0);
  });

  it("keeps apart different problems in the same file, and titles with nothing but stop words in common", () => {
    expect(
      findingSimilarity(
        f("Watchtower tile links are PlatButton render={<Link>} without nativeButton", ["src/watchtower/tile.tsx:12"]),
        f("Operator board: «Open item» renders Link in PlatButton", ["src/operator/board.tsx:40"]),
      ),
    ).toBe(0);
    expect(findingSimilarity(f("A fails"), f("B fails"))).toBe(0);
  });

  it("ranks the closest first and caps the list", () => {
    const report = f("Preview port stays bound after session deletion", ["apps/api/src/supervisor/supervisor.service.ts:1869"]);
    const near = f("Preview port stays bound after session deletion again", ["apps/api/src/supervisor/supervisor.service.ts:1900"]);
    const far = f("Preview port bound after deletion of the session list item", []);
    const none = f("Dark theme charts unreadable", ["src/charts/palette.ts:3"]);
    expect(similarFindings(report, [far, none, near])).toEqual([near, far]);
    expect(similarFindings(report, [far, none, near], 1)).toEqual([near]);
  });
});

describe("findingMatches", () => {
  const finding = { title: "Login form loses the typed email", context: "After a failed sign-in the field is cleared.", evidence: ["src/login.ts:4"] };
  it("needs every word of the query somewhere in the finding", () => {
    expect(findingMatches(finding, "login.ts")).toBe(true);
    expect(findingMatches(finding, "email cleared")).toBe(true);
    expect(findingMatches(finding, "email kubernetes")).toBe(false);
    expect(findingMatches(finding, "  ")).toBe(true);
  });
});

describe("findingEvidencePaths", () => {
  it("keeps repository files without the line, and never a path out of the repository", () => {
    expect(
      findingEvidencePaths([
        "kermanych/apps/api/src/findings/findings-tools.ts:100-101 — 'list_findings'",
        "./src/a.spec.ts › the tick",
        'sqlite3 ~/.kermanych/kermanych.sqlite "select 1"',
        "/etc/hosts.conf:3",
        "../outside/x.ts:1",
        "pnpm --filter @kermanych/api test",
        "src/a.spec.ts:9",
      ]),
    ).toEqual(["kermanych/apps/api/src/findings/findings-tools.ts", "src/a.spec.ts"]);
  });
});

describe("sightings", () => {
  const base = { ...good, kind: "bug" as const, evidence: ["src/a.ts:1"], sessionId: "s1" };
  const sightings = [
    { sessionId: "s2", evidence: ["src/a.ts:1", "src/b.ts:2"], createdAt: "2026-12-01T00:00:00.000Z" },
    { sessionId: "s2", evidence: ["src/c.ts:3"], createdAt: "2026-12-02T00:00:00.000Z" },
    { sessionId: "s3", evidence: ["src/b.ts:2"], createdAt: "2026-12-03T00:00:00.000Z" },
  ];
  it("counts distinct sessions and merges the evidence without repeats", () => {
    expect(findingSeenBy(base)).toBe(1);
    expect(findingSeenBy({ ...base, sightings })).toBe(3);
    expect(findingEvidence({ ...base, sightings })).toEqual(["src/a.ts:1", "src/b.ts:2", "src/c.ts:3"]);
  });
  it("puts the merged evidence and the count into the filed description", () => {
    const md = renderFindingDescription({ ...base, sightings }, { project: "P", branch: "b", session: "S" });
    expect(md).toContain("- `src/c.ts:3`");
    expect(md.trimEnd().endsWith("Seen again in 2 more sessions.")).toBe(true);
    expect(renderFindingDescription(base, { project: "P", branch: "b", session: "S" })).not.toContain("Seen again");
  });
});

describe("minionBaseCheckLine", () => {
  const commit = { sha: "0123456789abcdef0123456789abcdef01234567", subject: "fix: keep the email", at: "2026-12-05T10:00:00+02:00" };
  it("names the commits and asks for a check before any change", () => {
    const line = minionBaseCheckLine({ at: "x", paths: ["src/login.ts"], commits: [commit] }, "2026-12-01T09:00:00.000Z");
    expect(line).toBe(
      [
        "Kermanych checked the base branch: since the finding was reported on 2026-12-01, 1 commit changed files its evidence names (`src/login.ts`):",
        "- 0123456789 2026-12-05 fix: keep the email",
        "Before you change anything, check whether the problem is still there on this branch. If one of these commits already fixed it, finish with `not_needed` and name that commit.",
      ].join("\n"),
    );
  });
  it("says so when nothing changed, and marks a capped list", () => {
    expect(minionBaseCheckLine({ at: "x", paths: ["a.ts"], commits: [] }, "2026-12-01T09:00:00.000Z")).toMatch(/no commit changed the files .*\(`a.ts`\) since it was reported on 2026-12-01\.$/);
    const many = Array.from({ length: MINION_BASE_COMMITS_MAX }, () => commit);
    expect(minionBaseCheckLine({ at: "x", paths: ["a.ts"], commits: many }, "2026-12-01T09:00:00.000Z")).toContain(`${MINION_BASE_COMMITS_MAX} or more commits`);
  });
});
