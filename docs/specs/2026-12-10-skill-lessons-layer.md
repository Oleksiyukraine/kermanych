# Skill improvements as a lessons layer, not a personal copy

- **Date:** 2026-12-10
- **Branch:** `feature/skill-lessons-overlay-layer`
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-10).
- **Replaces:** decision 3 of `docs/specs/2026-11-04-skill-self-improvement.md` (the improvement
  goes into a personal copy) and decision 7 there (a rollback takes the later changes with it);
  the clean-ups of `2026-11-07-skill-improvement-review.md` (decision 7) and
  `2026-12-08-port-skill-improvements.md` (decision 4), which never ran.
- **Findings it settles:** `61112555`, `98565a13`, `3ddc75b8`, `da65aeca` (the personal copies
  hide the defaults and still teach dropped lessons), `f95fd143` (the «team text changed» line
  disappears after 100 records — the line itself goes).

## Problem

The first `improve_skill` call on a skill copies the whole text into a user-scope `ai_skills` row
(`apps/api/src/skills/skill-improvement.service.ts:209-235`). Precedence is repo > user > project >
workspace > default (`apps/api/src/skills/skills.service.ts:105`), so the copy hides the team or
default text completely, for good.

Measured on 2026-12-10:

- `~/.kermanych/skills/multi-b81c…/deep-analysis/SKILL.md` (the operator's library) is 10 946 bytes;
  the default, materialised in `397b766f…`, is 5 002. This interview's own session was handed the
  copy. The ~40 lessons #397 folded into the defaults on 2026-12-08 never reach the operator.
- The copies still teach dropped lessons: `kermanych-pull-request` opens the PR with
  `GH_TOKEN="$TOKEN" gh …` and never names `open_pull_request`; `kermanych-session` names
  `.gitworktree/<branch>`.
- After #397 two more lessons landed in copies only: `92741594` (deep-analysis, 2026-12-08) and
  `bcfcd10a` (minion-findings, 2026-12-09).
- The omp transcripts hold 65 applied `improve_skill` calls with 68 edits. 63 are pure insertions
  (`find` survives verbatim in `replace`: 54 after the anchor, 9 before it); 5 rewrite text, and 3
  of those are insertions in mid-sentence too. 39 of the 63 insertions continue a paragraph, 24
  are blocks of their own. Only 35 of the 68 anchors still occur in today's `DEFAULT_SKILLS`, so
  replaying the edits on a new default does not work.
- Text added per call: median 346 characters, 90th percentile 472, largest 777.

## Decisions

1. **A lesson is a standalone rule appended to the winning text.** For a skill whose text comes
   from the team (a project or workspace row) or from Kermanych's defaults, `improve_skill` takes
   `lesson`: one rule that reads without its surroundings. Kermanych stores it apart from the
   skill's text and, when the library resolves, appends it to whichever text won, under one
   heading at the end. A default or team update then reaches the operator, and the lessons stay.
   - Rejected: keep find/replace and put the inserted fragment after its anchor while the anchor
     still occurs, else at the end. Half the anchors are already gone; a fragment that moves to
     the end silently loses its referent («such swap»).
   - Rejected: keep find/replace and always put the fragment at the end: 39 of 63 fragments are
     mid-paragraph sentences.

2. **A team or default text is never rewritten by an agent.** `edits` apply only when the text
   that wins is the operator's own user-scope row. For a team or default skill, `edits` are
   refused with: add a `lesson`, or propose a change to the existing text with `report_finding`.
   No personal copy is ever created again.
   - Rejected: a rewrite makes a full copy, shown in «Навички» as «затіняє типову, змінену …»
     with an action that drops lessons already in the default. It keeps the mechanism that broke,
     for 5 edits in 5 weeks, plus new UI.

3. **«Відкотити» removes that one lesson.** Lessons do not build on each other, so the others
   stay and the confirmation names no «later changes». An edit of the operator's own skill keeps
   today's chain rollback (each edit's `find` rests on the text the previous one left).
   - Rejected: roll back the lesson with every later lesson of the skill.

4. **«Поширити на команду» moves the lesson into the team's lessons layer.** The lesson becomes a
   workspace or project lesson (the target as today: the scope the skill came from; a default goes
   to the record's workspace), appended in teammates' sessions to whatever their skill resolves
   to, and leaves the operator's layer so it does not appear twice. Default updates keep reaching
   the team. Only the workspace owner shares, as today (`ai_can_write`). Sharing an edit of the
   operator's own skill stays as it is.
   - Rejected: write the full text into the team row (a team-wide copy that hides future
     defaults); drop sharing for lessons.

5. **Existing copies: the last two lessons go into the defaults, and the copies are deleted
   automatically.**
   - This branch folds `92741594` and `bcfcd10a` into `DEFAULT_SKILLS`, reworded, as #397 did
     (see «Changes»). With them, every lesson of the operator's copies is either in a default or
     was dropped by the 2026-11-07 and 2026-12-08 reviews (the `gh` lessons 4, 5, 26, 56).
   - The api, after each sign-in, deletes the user's personal copies that `improve_skill` made:
     a user-scope `ai_skills` row whose oldest applied record of that skill has
     `created_copy = true` and `team_scope <> 'none'`. That skill's applied records go to a new
     state `retired` («знято разом із копією»). The operator's own skills (`matrix-is-here`,
     `team_scope = 'none'`) and copies made by hand (no such record) are not touched. The check is
     idempotent and finds nothing once the copies are gone.
   - Accepted risk, stated to the operator: a teammate's copy whose lessons are in no default
     loses them from their sessions; the records and their diffs stay in «Центр сповіщень».
   - Rejected: a «Повернути типову» button per copy (manual clean-up has not happened twice);
     turning the old fragments into lessons automatically (~40 would duplicate the reworded rules
     of the defaults, the `gh` lessons would come back); leaving the copies.

6. **Lessons show both in «Центр сповіщень» and in «ШІ-команда → Навички».**
   - «Центр сповіщень» keeps one entry per lesson: the diff (the text before and with the
     lesson), the reason, «Відкотити», «Поширити на команду».
   - «ШІ-команда → Особисте → Навички» gets a section «Ваші уроки»: lessons grouped by skill, each
     with its date and session, «Редагувати» and «Видалити». It is the full list of what is
     appended to the operator's sessions, including lessons whose record the 100-record limit
     pruned. At workspace and project scope the same section lists the team's lessons; members
     read, the owner edits and deletes.
   - Rejected: «Центр сповіщень» only (a pruned record leaves a lesson nobody can see or remove;
     team lessons would be visible nowhere).

## Defaults not raised in the interview

- **Storage.** A new table `ai_skill_lessons`: `id`, one owner of `workspace_id` / `project_id` /
  `user_id` (the `ai_skills` check), `skill_name` (the `ai_skills.name` check), `body`
  (1–1 000 characters), `improvement_id` (nullable, `on delete set null`, so pruning a record
  keeps the lesson), `session_name`, `created_at`, `created_by`, `updated_at`, `updated_by`. RLS
  is `ai_skills`'s: `ai_can_read` / `ai_can_write`. Lessons live apart from `skill_improvements`
  because that table keeps only the newest 100 records per user.
- **The record.** `skill_improvements` gains `lesson text` (1–1 000 characters, nullable). A
  lesson record carries `lesson` and `edits = '[]'`; an edit record carries 1–5 edits and no
  `lesson` (one check over both). `state` gains `retired`. `before_body` is the resolved text
  before the change (the base with the lessons it already had); the text after is computed:
  the lesson appended the way the resolver appends it.
- **Rendering.** After the winning text, a blank line, `## Lessons from sessions`, then one bullet
  per lesson: workspace lessons, then project lessons, then personal ones, oldest first within
  each. A multi-line lesson is indented under its bullet. The heading is English, like the skills.
- **Limits.** A lesson is at most 1 000 characters (the largest measured addition is 777). The
  resolved text with every lesson must stay within `SKILL_TEXT_MAX` (64 000 bytes); a lesson that
  would pass it is refused. 5 improvements per session, as today.
- **Where lessons apply.** To the library text that wins for the session (default, workspace,
  project or the operator's own row), on every runtime that receives the library: omp's
  materialised `SKILL.md` and claude-code's assigned-skill block. Not when a repository skill of
  that name wins (the tool keeps refusing repository skills), and not when the skill is turned
  off at a scope. A lesson whose skill no longer exists anywhere is not delivered; «Ваші уроки»
  marks it «навички немає» and offers «Видалити».
- **The tool.** `improve_skill` takes `skill`, exactly one of `lesson` or `edits`, `summary` and
  `reason`. Its description says: for a team or default skill write one `lesson`, a general rule
  that reads on its own at the end of the skill; `edits` only for the operator's own skills; a
  change to a team or default text goes to `report_finding`. The staleness refusal
  (`HandedSkills`) compares the resolved text with its lessons, as it compares the text now.
- **«Центр сповіщень».** The «the team text changed under your copy» line and its check
  (`copyOrigin`, `changedUnder`, `teamChanged`) go: no copy can be made any more, and the
  migration retires the old ones. The rollback action `delete-copy` goes with them; `restore`
  stays for own-skill edits. A `retired` entry shows its state and offers no action.
- **Concurrency.** Improvements of one skill stay serialised per user in the api; a lesson is an
  insert, so two sessions never overwrite each other.
- **Egress.** Each library read adds the readable lessons rows: ~10 lessons × ~0.4 KB per launch.

## Changes

- **Cloud migration** (`supabase/migrations/2026121009…_skill_lessons.sql`, forward-only):
  `ai_skill_lessons` with its RLS, grants and touch trigger; `skill_improvements.lesson`, the
  combined lesson/edits check, `state` with `retired`.
- **`packages/core`:**
  - `skill-improvements.ts`: `SKILL_LESSON_MAX`; `validateImproveSkillArgs` takes `lesson` xor
    `edits`; the lessons renderer (shared by the resolver and the diff); `skillImprovementAfter`
    for lesson records; `rollbackPlan` with a `delete-lesson` action, without `delete-copy`;
    `copyOrigin` removed; `retired` state; a pure plan of which copies the migration retires.
  - `skills.ts`: `deep-analysis` step 4 gains `92741594` (when the live check is done, leave the
    shared preview on a screen where the change shows in full and name it in the reply);
    `minion-findings` gains `bcfcd10a` (when swapping a test between the fixed and unfixed code
    with a saved patch, save the patch again after the last edit to the fix and check `git diff`
    after `git apply`).
  - Types for a lesson row.
- **`packages/cloud`:** lesson reads for a scope's owners, insert, update, delete, move (share);
  the record insert with `lesson`; the state update with `retired`.
- **`apps/api`:**
  - `SkillsService`: the library read includes the lessons of the same owners (same cache,
    `forgetLibrary` drops both); `resolveSkills` appends them; materialisation and the assigned
    block use the result.
  - `SkillImprovementService`: the lesson path (insert the lesson, record it, refuse past the
    size cap) and the edit path only on the operator's own row; the copy branch goes.
  - `improve-skill-tool.ts`: the schema and description of decision 1 and 2.
  - The copy retirement after sign-in (decision 5), failures logged and retried at the next
    sign-in.
- **`apps/ui`:**
  - `stores/notification-center.ts`: rollback and share of a lesson; the `teamChanged` line gone;
    the `retired` state.
  - «ШІ-команда → Навички»: the lessons section at user, project and workspace scope (decision
    6), with the async primitives of README → Design → Async states.
  - i18n `uk` / `en`.
- **Docs:** `kermanych/README.md`, «Agents improve your skills» and the «Центр сповіщень» part:
  where a lesson lands, the two argument forms, rollback and sharing of a lesson, the «Ваші
  уроки» section, the one-time retirement of copies.

## Verification

- **core unit tests:** argument validation (`lesson` xor `edits`, the 1 000-character cap); the
  renderer's order and indentation; `skillImprovementAfter` of a lesson record; the rollback plan
  of a lesson; the retirement plan (an `improve_skill` copy of a default is retired; an own skill,
  a hand-made copy and a copy whose creating record is gone are not).
- **api unit tests:** a lesson on a default skill reaches the materialised text and the assigned
  block, after the default's text; a workspace lesson comes before a personal one; `edits` on a
  default are refused, on an own skill applied; the size cap; the staleness refusal with lessons;
  the retirement deletes the copy and marks its records, and a second run does nothing.
- **ui unit tests:** the store's lesson rollback and share; the lessons section's states.
- **Checks:** `@kermanych/core`, `@kermanych/cloud`, `@kermanych/api`, `@kermanych/ui` typecheck
  and the test files above, one run at a time, at most 4 workers.
- **Live:** needs a preview signed in to the cloud (no test accounts are configured): the
  operator's copies are gone from `~/.kermanych/skills/<project>/`, `deep-analysis` there equals
  the default plus any new lessons, a session's lesson appears in «Ваші уроки» and in
  «Центр сповіщень», and «Відкотити» removes only it. Without a sign-in, this is reported as not
  exercised.
