# A scheduled run's findings in its notification

- **Date:** 2026-12-01
- **Branch:** `feature/fix-improvement-notification-findings`
- **Scope:** `apps/ui` only (the slip view, the slip card, i18n `uk` / `en`), `kermanych/README.md`.
  No api route, no migration, no core change.
- **Builds on:** `docs/specs/2026-10-13-agent-findings.md` («Знахідки»),
  `docs/specs/2026-11-06-scheduled-tasks.md` (decision 6, the feed),
  `docs/specs/2026-11-24-notification-panel-actions.md` (the slip view's footer).
- **Status:** decisions agreed with the operator in the deep-analysis interview (2026-12-01).

## Goal

The notification of the scheduled run «Покращення фічі BE» (30 Nov, 10:07) says: «…і знайшов 5
проблем: 2 безпекові, 2 баги, 1 техборг. Усі передав у «Знахідки»». The operator opens it and finds
no findings anywhere near it. A finding is never abstract: it belongs to the session that reported
it. The notification must show the findings of its run's session.

## Context

- **The findings exist.** The run's session (`Розклад · Покращення фічі BE · 2026-11-30 10:00`)
  holds the 5 findings in `session_findings`, all `open`. On this machine the 41 scheduled-run
  sessions hold 35 findings, none filed or dismissed.
- **They are out of sight.** A project run's slip carries `sessionId`
  (`packages/core/src/schedules.ts`, `ScheduleSlip`), but the slip view
  (`apps/ui/src/components/assistant/ScheduleSlipView.vue`) shows only the first line of the answer
  and has no way to the session: a click on the slip stopped opening the session in `f290f200`, and
  «Відкрити сесію» left the view by `docs/specs/2026-11-24-notification-panel-actions.md`,
  decision 2. The findings are reachable only through «Агенти» → the run's session → «Знахідки».
- **The list already exists as a component.** `components/agents/SessionFindings.vue` takes a
  `Session`, loads `GET /sessions/:id/findings`, reloads when `session.openFindings` changes, and
  files («Створити задачу →», a dialog to the board, Jira or Plane) or dismisses («Відхилити»).
  ЦУК's research panel already embeds it behind «Знахідки N»
  (`components/assistant/ResearchAssistant.vue`), so it works inside the console's overlay.
- **The session is in the UI already.** `stores/orchestrator.ts` `sessions` holds every session
  of this machine, archived ones included (`RegistryService.listSessions` filters nothing), and
  `session_update` keeps `openFindings` current.
- **One-shot runs** (an agent task without a project) have no `kermanych` MCP server and so no
  findings; their slip has no `sessionId`.

## Decisions

1. **The findings show in the slip view, under the run's text.** When the slip has a `sessionId`
   and that session is known, the view renders `SessionFindings` for it below the answer, headed
   «Знахідки · N» (N = all findings of the session). Every row keeps what it has on «Агенти»:
   kind, title, context, evidence, acceptance criteria, suggested fix, «Створити задачу →» and
   «Відхилити»; filed and dismissed rows show their state. (Operator.)
   - A session with no findings shows no block. A session that was deleted (its findings went
     with it) shows no block either.
   - Rejected: a «Знахідки N» toggle in the view's head that swaps the text for the list, as the
     research panel does (one more click to the thing the text talks about). Rejected: a link to
     «Агенти» → session → «Знахідки» (brings back the jump out of ЦТ the operator removed twice).
     Rejected: only changing the run's instructions so the agent stops saying «передав у
     Знахідки» (the findings stay hidden).
2. **The slip card in the feed shows «⚑ N знахідок».** N is the session's open findings
   (`Session.openFindings`), in the card's meta line (`ScheduleSlipCard.vue`, `ssc__meta`), live:
   filing or dismissing one lowers it, and at 0 the mark goes. The ⚑ is the one the session card
   on «Агенти» uses. (Operator.)
   - Rejected: nothing on the card (the operator learns of findings only by opening the slip, or
     if the agent happened to mention them in its first line). Rejected: adding open findings to
     the «Сповіщення» tab counter (the badge would stop meaning «new notifications»).
3. **«Видалити сповіщення» asks first when the run still has open findings.** The confirmation
   (`confirmAction`, as «Видалити» of a scheduled task asks) says the findings stay in the
   session on «Агенти»: «У запуску N нерозглянутих знахідок. Вони лишаться в сесії на «Агентах».
   Видалити сповіщення?». With no open findings the slip goes at once, as today. Deleting the slip
   never touches the findings. (Operator.)
   - Rejected: deleting silently (the findings drop out of sight again, which is the bug this
     fixes). Rejected: dismissing the open findings with the slip (a dismissal cannot be undone,
     later runs then skip those problems, and one click would drop security findings unread).

## Defaults not raised in the interview

- **Existing notifications need nothing.** The findings are read from the session at display
  time, and every project run's slip already carries `sessionId`, so the slips already in the
  feed show their findings as soon as the change ships. No backfill, no command after deploy.
- **The footer stays as it is.** «Створити задачу» still turns the run's result into a task;
  each finding files itself through its own «Створити задачу →».
- **The run's instructions stay.** Telling the agent its findings went to «Знахідки» is true once
  they show under its text.

## Changes

- `apps/ui`:
  - `components/assistant/ScheduleSlipView.vue`: the run's session from the orchestrator store;
    the «Знахідки · N» block with `SessionFindings` under the text; the confirmation before
    deleting a slip whose session has open findings.
  - `components/agents/SessionFindings.vue`: emits `count` (all findings of the session) once its
    list has answered, so the slip view shows the block only when there is something in it.
  - `components/assistant/ScheduleSlipCard.vue`: «⚑ N знахідок» in the meta line.
  - i18n `uk` / `en`: the block heading, the card mark (plural), the confirmation's title and
    message.
- `kermanych/README.md`: «Задачі за розкладом → Where to see them» (the findings under a run's
  text, the mark on its slip, the question before deleting) and «Agent findings («Знахідки»)» →
  «Where» (a scheduled run's findings also show in its notification).

## Verification

- `apps/ui`: `vue-tsc --noEmit` clean; `vitest run --maxWorkers=4` on `notification-center`,
  `schedules`, `findings`, `i18n-completeness`, `i18n-plural`: 62 passed.
- Live preview (`KERMANYCH_PREVIEW=1`, seeded DB with two run slips: one whose session holds a
  `security` and a `bug` finding, one whose session holds none):
  - the feed showed «⚑ 2 знахідки» on the first slip and nothing on the second;
  - the first slip's view listed both findings under the text, headed «Знахідки · 2», with
    «Створити задачу →» and «Відхилити»;
  - «Відхилити» turned the row into «відхилено» and the card's mark into «⚑ 1 знахідка» live;
  - «Видалити сповіщення» asked «Нерозглянутих знахідок у цьому запуску: 1. Вони лишаться в
    сесії на «Агентах».»; «Видалити» removed the slip, and both findings stayed in
    `session_findings` (one `dismissed`, one `open`);
  - the second slip's view showed no findings block, and «Видалити сповіщення» removed it at
    once.
- Not exercised: filing a finding from the slip view into a real board, Jira or Plane (the
  preview has no cloud); the dialog is the same `SessionFindings` one «Агенти» and the research
  panel use.
