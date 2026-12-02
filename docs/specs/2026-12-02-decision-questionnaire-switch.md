# A switch to turn «Анкета рішень» off

- **Date:** 2026-12-02
- **Branch:** `feature/disable-batched-session-questions`
- **Builds on:** `docs/specs/2026-12-02-decision-questionnaire.md`

## Goal

«Анкета рішень» shipped on for everyone: agents put independent questions into one form, and the
«Глибокий аналіз» prompt, the `deep-analysis` skill and the `/ask` helper ask in waves. The operator
asked whether it can be turned off to get the previous behaviour back: one question per message,
answered in the composer.

## Context

- There was no switch. `spawnOpts` (`apps/api/src/supervisor/supervisor.service.ts`) gave
  `ask_decisions` to every operator session except unattended runs and discussion branches.
- The «ask in waves» rule is in four places: `deepAnalysisPrompt` (core `deep-analysis.ts`), the
  default `deep-analysis` skill (core `skills.ts`), the operator's library copy of that skill
  (updated with `improve_skill`), and the `/ask` helper (core `helpers.ts`).
- Native sessions get no system append from Kermanych; the only text of Kermanych's they receive
  is a deep-analysis card's wrapped prompt plus the skill block.

## Decisions

1. **A switch in Settings, not a revert.** «Налаштування → ШІ-провайдер → «Анкета рішень»», a
   checkbox «Ставити незалежні питання разом однією анкетою». *Rejected:* reverting the feature —
   it removes it for operators who want it, and bringing it back is a large change again.
2. **Machine-local.** Stored in the api's SQLite (`questionnaire_settings`, single row), like
   `native_settings`. *Rejected:* a cloud profile column — needs a Supabase migration and a client
   that knows it, for a preference that is cheap to set once per machine.
3. **On by default.** No row reads as on, so nothing changes until the operator turns it off.
4. **Off is the full previous behaviour, native sessions included.**
   - No session gets `ask_decisions`.
   - An operator's managed session (not an unattended run, not a tool-less discussion branch)
     gets a system-append paragraph (`ONE_QUESTION_APPEND`, core `decision-questionnaire.ts`):
     ask one question per message with options and a recommendation, end the turn, and this
     overrides any skill, prompt or helper that says to batch. An append, not edits to the skill
     and helper texts: the operator's own library copy of `deep-analysis` cannot be rewritten per
     machine, and one override covers all of them.
   - `deepAnalysisPrompt(task, { questionnaire })` restores the previous step 2 («one question per
     message … Use your harness's tool for asking the user if it has one»), with one question per
     call and a sentence that overrides the skill block's waves. It reaches native sessions too.
   *Rejected:* keeping the tool with one question per call — the form stays, which is not the
   previous behaviour.

## Changes

- **core:** `QuestionnaireSettings` (`types.ts`); `ONE_QUESTION_APPEND`
  (`decision-questionnaire.ts`, exported); `deepAnalysisPrompt` takes `{ questionnaire }`.
- **api:** `questionnaire_settings` table, `getQuestionnaireSettings` / `setQuestionnaireSettings`
  (`registry.service.ts`); `GET` / `PUT /api/account/questionnaire` (`account.controller.ts`,
  `enabled` must be a boolean); `spawnOpts` withholds the tool when off; `systemAppendOpts` takes
  the session id and adds `ONE_QUESTION_APPEND` when off; `unattended(id)` shared by both;
  `openingPrompt` passes the switch to `deepAnalysisPrompt`.
- **ui:** the checkbox in `SettingsPage.vue` («ШІ-провайдер»), loaded with `useLoadPhase` +
  `KSkeleton`, saved with `useOptimisticValue`; `api.questionnaireSettings` /
  `setQuestionnaireSettings`; `i18n/{uk,en}` `settings.questionnaire`.
- The switch applies when a session next starts or resumes; a running child keeps the tools it
  was started with, so a form already open stays until it is answered.

## Verification

- core `test/deep-analysis.spec.ts` (new case: the off prompt asks one question per message,
  names no `ask_decisions`, overrides the waves) with `skills.spec.ts`, `helpers.spec.ts`: 19 passed.
- api `test/questionnaire.spec.ts` (new cases: switch off → no host tool and the append present;
  an unattended run gets no append; switch on → no append), `test/supervisor.native.spec.ts` (new
  case: a native deep-analysis card gets the one-question prompt with the switch off),
  `test/sessions.from-task.spec.ts`, `test/account.controller.spec.ts`,
  `test/rpc-session.host-tools.spec.ts`: 68 passed.
- ui `test/i18n-completeness.spec.ts`: 10 passed.
- `tsc --noEmit` (api): clean. `vue-tsc --noEmit` (ui): only the four existing
  `Cannot find module '@kermanych/api'` errors in `src-electron/` (no api build output in this
  worktree), none in the changed files.
- Live preview, «Налаштування → Застосунок → ШІ-провайдер»: the checkbox loads checked; a click
  sent `PUT /api/account/questionnaire` (200) and `GET` then returned `{"enabled":false}`; after a
  reload it stays unchecked. `PUT` with `{"enabled":"no"}` → 400 «enabled must be a boolean».
- Not verified: a live agent session with the switch off (whether the model follows the append
  over the skill text is observed only through the prompt it receives).

## Documentation impact

`kermanych/README.md`: a paragraph «Switching «Анкета рішень» off» after the «Анкета рішень»
paragraph.
