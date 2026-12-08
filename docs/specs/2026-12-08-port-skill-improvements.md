# Skill improvements of the last month: what goes into Kermanych's defaults

- **Date:** 2026-12-08
- **Branch:** `feature/port-skill-improvements-to-platform`
- **Builds on:** `docs/specs/2026-11-07-skill-improvement-review.md` (the first review, records 1–12,
  and its decision 7: worth keeping goes into `DEFAULT_SKILLS`, the operator's copies are deleted).
- **Scope:** `packages/core` (`skills.ts` defaults, `agents.ts` `baseSyncBlock`, `doc-policy.ts`
  policy lines). No api, ui or cloud schema change.

## Goal

The operator asked which of the month's `improve_skill` changes to their personal skill layer are
worth carrying into the platform's defaults, so every user gets them.

## Context

- The cloud (`skill_improvements` under the operator's JWT, 2026-12-08): **63 records**, 61 applied,
  2 rolled back. Records 1–12 were reviewed on 2026-11-07; this document covers 13–63.
- The operator's user-scope `ai_skills` rows: `deep-analysis` (9 907 bytes; the default 1 892),
  `minion-findings` (6 317 / 1 822), `kermanych-pull-request` (4 608 / 1 660),
  `kermanych-session` (2 829 / 1 321), `design-spec` (2 637 / 1 240), `task-spec`, `qa-tester`,
  `api-request`, `preview-config`, `frontend-handoff`, plus `matrix-is-here` (own skill).
- The 2026-11-07 clean-up never ran: the old records and copies are still there. The copies outrank
  the defaults, so the operator does not get later default changes. Two copies are already wrong:
  - `kermanych-pull-request` opens the PR with `gh` and teaches `GH_TOKEN`, while the default and
    `openPrBlock` use the `open_pull_request` tool (`docs/specs/2026-12-07-git-providers.md`);
  - `kermanych-session` names `.gitworktree/<branch>`, the default `.worktrees/<branch>`.
  - `api-request` lacks the default's newer «Requirements» and «Assumptions about the backend».

## Decisions

1. **The bar for a default.** A lesson goes in when it rests on a real event (an operator correction,
   a redone step), is not about one repository, and still holds on today's platform. Each goes in
   reworded tersely; several lessons with one root merge into one rule.
2. **A flaw in Kermanych's own instruction is fixed there, not in a skill** (as decision 4 of the
   first review): the base-sync lessons go into `baseSyncBlock`, the handoff lesson into the policy
   line.
3. **`gh` lessons are dropped.** The PR is opened with `open_pull_request`, and `gitWithToken` is
   the one token form for git; lessons about `gh` identities and errors describe a path the platform
   no longer takes.
4. **The operator's copies stay until the build with these defaults runs.** Deleting them first
   would drop the kept lessons in between (first review, decision 7). The clean-up is the operator's
   call after the merge.

### Records 13–63

| # | Skill | Lesson | Verdict |
|---|---|---|---|
| 13 | api-request | a filter «for speed» on a whole-company aggregate is not cheaper | dropped: covered by the default's «Assumptions about the backend» |
| 14 | deep-analysis | the whole proposal in one message when the operator asks for it | default |
| 15 | minion-findings | flaky: fix the assertion the failure names, not the suspected line | default |
| 16 | kermanych-session | `GIT_TOKEN` for every remote git command from the first attempt | default, in `gitWithToken`'s form, not `extraheader` |
| 17 | minion-findings | install dependencies in a fresh worktree before reproducing | default, one line for every kind («unless the worktree's setup did») |
| 18 | minion-findings | layout bugs: measure in a browser, not jsdom | default |
| 19, 22 | minion-findings | sweep the forced delay, past `waitFor`'s 50 ms | default, merged |
| 20 | minion-findings | a new test passing on the old code: did its waits wait? | default |
| 21 | minion-findings | keep the failing tests' names | default |
| 23 | minion-findings | probe into a temp file, not `console.log` | dropped: one runner's reporter |
| 24 | minion-findings | the fix moved into a new module: the stash proves nothing | default |
| 25, 29 | kermanych-pull-request | after the base merge: old paths of moved exports; reinstall and rebuild | `baseSyncBlock` step 4 |
| 26, 56 | kermanych-pull-request | fine-grained token without PR rights; `Head sha can't be blank` from `gh` | dropped (decision 3) |
| 27, 37, 41 | design-spec | lazy images and dialogs break `full_page`; states by the switch, not a reload; open every shot | default, merged into step 5 |
| 28 | preview-config | `setup` must not change tracked files | default |
| 30 | deep-analysis | show UI placements; ask for the preview sign-in early | default |
| 31 | deep-analysis | number options, never letter them | default, for plain text (the form numbers its own) |
| 32, 34 | deep-analysis | read other repositories at the fetched remote; re-check after a pause | default, merged |
| 33, 44, 51 | deep-analysis | an option must be able to work: roles, API route and fields, the surface at that moment | default, merged |
| 35 | kermanych-session | give the worktree path of files the operator opens | default |
| 36 | design-spec | «make it look better»: 3–4 rendered variants side by side | default |
| 38 | deep-analysis | explain the concept first; cover every supported platform | default |
| 39, 43 | deep-analysis | every decision its own question (backfill too); access through existing roles | default |
| 40 | frontend-handoff | a handoff required by the policy follows the skill too | the policy lines name their skills |
| 42 | deep-analysis | options with paid services carry the price | default |
| 45 | minion-findings | swapping test versions with `git checkout <stash> --` stages the file | dropped: one-off |
| 46 | kermanych-session | commit as you go in the repository's commit style | default |
| 47 | deep-analysis | check whether a production exists; do not ask how another team plans | default |
| 48 | task-spec | restores the copy's own broken structure | nothing: the default is intact |
| 49 | deep-analysis | word questions as a difference from the operator's example | default |
| 50 | design-spec | a shell with no 390 layout: shoot its smallest real window | default |
| 52, 63 | deep-analysis | waves via `ask_decisions`; answer a question before any form | already in the default |
| 53, 55 | deep-analysis | build options around the product's existing commands and agents | default, merged |
| 54 | deep-analysis | detailing a settled choice: stay inside it, closest variant first | default |
| 57 | deep-analysis | check «X does not exist» against the operator's examples | default |
| 58 | deep-analysis | delegated decisions are the go-ahead; a pain without a solution starts with a diagnosis | default |
| 59 | deep-analysis | questions of one wave must not break each other | default |
| 60 | kermanych-pull-request | `list_findings` before naming out-of-scope problems in the PR | default |
| 61 | kermanych-session | `.env` is copied once; carry over a variable added later | default |
| 62 | minion-findings | security: a failing test, and the mechanism asserted | default |

## Changes

- `packages/core/src/skills.ts`, `DEFAULT_SKILLS`:
  - `kermanych-session`: records 16, 35, 46, 61;
  - `kermanych-pull-request`: record 60;
  - `deep-analysis`: records 14, 30–34, 38, 39, 42–44, 47, 49, 51, 53–55, 57–59 (4 676 bytes,
    under half of the operator's copy);
  - `minion-findings`: records 15, 17–22, 24, 62;
  - `design-spec`: records 27, 36, 37, 41, 50;
  - `preview-config`: record 28.
- `packages/core/src/agents.ts`, `baseSyncBlock` step 4: reinstall and rebuild after a merge that
  changed manifests or workspace exports; search the merged tree for paths this branch moved.
- `packages/core/src/doc-policy.ts`, `policyLine`: the spec, plan, handoff and API-request lines
  name the skill to write the document by (`task-spec`, `task-plan`, `frontend-handoff`,
  `api-request`), as the design line already names `implement-from-design`.

## Verification

- `@kermanych/core`: `tsc --noEmit`; `skills.spec.ts`, `agents.spec.ts`, `doc-policy.spec.ts`,
  `deep-analysis.spec.ts`, `minion.spec.ts`.
- `@kermanych/ui`: `assignments.spec.ts` (both harness skills stay under `ASSIGNED_BYTES_WARN`).
- Not verified: a live session reading the new texts. The operator's own sessions keep their
  personal copies until those are deleted (decision 4).

Results: core `tsc --noEmit` clean; the five core files 53/53; ui `assignments.spec.ts` 14/14 (the
harness pair is 4 734 bytes, the limit 8 192); api `skill-improvement.spec.ts`,
`supervisor.docs-gate.spec.ts`, `skills.materialize.spec.ts` 55/55 (after building
`@kermanych/core` and `@kermanych/cloud` in this fresh worktree).

## Documentation impact

None — the defaults' text and Kermanych's prompts change; no command, route, config key or flow
the README describes.
