# «Анкета рішень» and «Крок для людини» kept through a restart

- **Date:** 2026-12-16
- **Branch:** `feature/persist-decision-questionnaire`
- **Source:** finding `0497d11e` («Анкета рішень» гине при перезапуску Kermanych: агент питає
  наново, форми, що чекали ≥1 год, губляться в 24%), the scheduled «Аналіз фічі проєкту» run of
  2026-12-16 (the two-week recount of `2026-12-02-decision-questionnaire.md`, decision 14).
- **Changes:** decision 12 of `2026-12-02-decision-questionnaire.md` (nothing persisted) and the
  «asks again» line of `2026-12-05-resume-agents-after-restart.md`, decision 4.

## Goal

From 3 to 16 December the operator was shown 116 forms; 18 ended with «RPC client disconnected
before host tool execution completed», 11 of them through a restart of the app. Of the forms that
waited an hour or more, a restart cut 5 of 21 (24%) — the ones left for later, overnight. Each
re-ask was a model turn of 128k–1.46M input tokens; one session fell back to questions in prose,
another was started anew.

An open form, with the operator's draft, survives a restart of Kermanych: after the start it is
shown again, the same, in the session, on «Пульт» and in the voice conversation, without a model
turn; the answer (or a message written instead) reaches the agent as one message. The same for an
open «Крок для людини».

## Context

- The form lived only in `Live.questionnaire` (`supervisor.service.ts`), the step in
  `Live.humanStep`, the draft only in the UI store `decision-drafts.ts`.
- On a quit omp writes the call's result as an error and the turn ends (or the file ends on the
  dangling call after a `kill -9`). The turn marker `turn_open_at` stays on the row, so
  `resumeCutTurns` sent `RESTART_RESUME_PROMPT` and the agent asked again.
- omp cannot complete a host call of a child that is gone: whatever answers the form after a
  restart has to reach the agent as a prompt.

## Decisions

The finding's proposal, taken as written; the operator's deep analysis was not asked for.

1. **The open call is stored on the row:** `sessions.pending_host_call`, the supervisor's own JSON
   (`supervisor/kept-call.ts`: `kind`, `callId`, `toolCallId`, the questions and the draft, or the
   step), written when the form or step shows, cleared when it closes in any way the app did not
   cause — answered, replaced by a message, withdrawn (`host_tool_cancel`), its tool's end frame,
   `agent_end`, the child's exit. Not while the app quits (`destroyed`): omp ends every call on its
   way down, and those are the ones to keep. Cleared by `callId`, so a form and a step opened in one
   message do not clear each other's row. One column holds one call: of a form and a step opened
   together, the one shown last is kept.
   *Rejected:* a column per kind — a form and a step together is a case no recorded session has.
2. **A step is kept only while its command has not run.** Once it runs, a restart cuts a command,
   not a question: the turn is continued like any cut turn (`RESTART_RESUME_PROMPT` tells the agent
   to check the state).
3. **At start** (`restoreKeptCalls`, before the slot queue is restored) a stored call is shown again
   (`kept`) and the row's turn marker is cleared, so `resumeCutTurns` does not continue that turn. A
   row left `queued` rests at `done`, as a wake rests it. Not kept, the column cleared: an archived,
   merged or native row, a managed claude-code row, one with no saved conversation, and one with a
   parked message (`pending_prompt`) — that message goes in instead.
4. **How it shows.** `merge()` puts the session at `waiting_input` with a `pendingUiRequest` built
   from the call (`restored: true`), whatever a child woken to read the log says, so «Агенти»,
   «Пульт», the voice conversation, notifications and the ЦУК digest need nothing of their own. No
   child is spawned until the operator opens the session (the UI wakes a `restored` one to bring
   its log back, `historyLoadFor`) or answers. The log has a notice (`restart_questionnaire_kept` /
   `restart_human_step_kept`): after a wake's rehydrate, and as the only row of a dormant log.
5. **The answer is a message.** «Надіслати» on a kept form, a kept step's result, and a message the
   operator writes instead (decision 7 of the questionnaire spec) go to the agent as Kermanych's
   prompt `keptCallPrompt(tool, reply)` (core `restart-resume.ts`): the restart cut the call, this
   is the operator's reply, treat it as the call's result and do not ask again; anything else that
   ran is gone. `reply` is exactly what the call would have returned (`decisionResultText`,
   `decisionMessageResultText`, `humanStepResultText`, `humanStepMessageResultText`). It goes
   through `deliver` — the agent slots, the wake — always as a `prompt`: the composer steers into a
   session waiting on the operator, but no turn runs behind a kept call. An answer resets the
   automatic continues, as a message does. A wake that fails gives the form back.
6. **Closing a kept call otherwise.** ■ withdraws it and rests the session `stopped`; finishing or
   deleting the session drops it; any of Kermanych's own prompts drops it (the agent hears nothing
   of it then, as before this change). `/compact` does not.
7. **The draft lives on the api.** The UI store sends the form as it stands 500 ms after the last
   change (`PUT /api/sessions/:id/decision-draft {requestId, answers}`, answering `{saved}`); the
   api keeps it on the live form and in the stored call and hands it back as
   `pendingUiRequest.draft`. The desktop form and «Пульт» open on it. Not broadcast on save: the
   window that typed it has it. A failed save only logs: the form on screen is the draft.
   *Rejected:* `lib/drafts.ts` (localStorage, device-local) — «Пульт» would not see it, and the
   draft would outlive its form with nothing to clear it.
8. **The tool descriptions** keep «if the call fails because the session was interrupted, ask
   again», adding: unless a later message says Kermanych kept the form (step) and carries the
   reply.

### Accepted gaps

- A step whose command the operator started after the restart: if the app restarts again while it
  runs, the turn is continued as cut only while no other turn of the session has closed the marker.
- A message written instead of a kept form, parked for a slot, reaches the agent without the
  note about the cut form if the app restarts again before it goes in: a parked message keeps only
  its text. A parked answer keeps the note (it is part of its text).
- A voice message that replaces a kept form is not recognised as voice when the history is
  reloaded (the wrapper is its first line).

## Changes

- **core:** `RpcExtensionUIRequest.draft` / `.restored`; `readDecisionDraft`,
  `DECISION_DRAFT_TEXT_MAX`; `keptCallPrompt`; notice codes `restart_questionnaire_kept`,
  `restart_human_step_kept`; the two tool descriptions.
- **api:**
  - `registry.service.ts`: column `sessions.pending_host_call`; `setPendingHostCall`,
    `clearPendingHostCall(id, callId)`, `pendingHostCalls()`.
  - `supervisor/kept-call.ts` (new): the stored shape, its tolerant reader, the request it shows.
  - `supervisor.service.ts`: store on show, forget on close (`storeQuestionnaire`,
    `forgetStoredCall`, `dropQuestionnaire`, `dropHumanStep`); `restoreKeptCalls`, `kept`,
    `takeKept`, `dropKept`, `answerKept`, `runKeptStep`, `endKeptStep`, `keptNotice`;
    `saveDecisionDraft`; `merge`, `getTranscript`, `doResume`, `resumeCutTurns`, `deliver` /
    `deliverNow`, `stopSession`, `finishSession`, `finishReadOnly`, `deleteSession`. `answerUi`
    returns a promise for a kept call.
  - `sessions.controller.ts`: `PUT /sessions/:id/decision-draft`; `/answer` awaits.
    `remote-phone.ts` / `remote-server.ts`: `/answer` awaits.
- **ui:** `stores/decision-drafts.ts` (the api's draft, the debounced save), `lib/api.ts`,
  `lib/open-session-history.ts`, both catalogs.
- **remote:** `DecisionForm.vue` opens on `draft`.
- **docs:** README «Restart», «Анкета рішень», «Крок для людини»; the two earlier specs note the
  change.

## Verification

Run on 2026-12-16 after the last code change.

- `pnpm --filter '@kermanych/ui^...' build` (core, cloud, remote with `vue-tsc`, api `nest build`),
  `pnpm --filter @kermanych/api typecheck`, `pnpm --filter @kermanych/ui typecheck`: clean.
- api, whole suite (`vitest run --maxWorkers=4`): 164 files, 1870 tests passed, 4 skipped. New:
  `test/questionnaire.restart.spec.ts` (6) — a form open at a quit (omp ending the call and the
  turn on its way down) is shown again with its draft, no child, no continue prompt, the turn mark
  cleared, the dormant log's notice; «Надіслати» wakes the session and sends one prompt,
  `keptCallPrompt` of the form's result, and a second answer is `questionnaire_closed`; an
  incomplete answer is refused and the form stays; a composer message (sent as `steer`) replaces
  the form and goes in as a prompt saying so; ■ withdraws it and rests `stopped`; an answered form
  and a child that died while the app ran leave nothing to keep; a kept step runs in a terminal,
  marks the turn, lets a message through meanwhile, and sends its result as one message.
- ui `decision-form`, `open-session-history`, `voice-store`, `i18n-completeness`,
  `runtime-messages`: 44 passed (new: the form opens on the api's draft and saves the edits once
  they rest, a draft that does not fit is ignored, a restored session is woken on open). core
  `decision-questionnaire`, `i18n-codes`: 25 passed.
- **Not verified:** a live run with a real omp and the running app (no signed-in workspace in the
  preview; the omp side — a prompt after `switch_session` on a file whose last call errored — is
  the path `2026-12-05-resume-agents-after-restart.md` measured); «Пульт» in a browser (its
  `DecisionForm` change is typechecked only); the voice conversation over a kept form.

## Documentation impact

`kermanych/README.md`: «Restart («Продовжити після перезапуску»)» (a turn waiting on a form or a
step is not continued), «Анкета рішень» (the draft on the api, a form kept through a restart),
«Крок для людини» (a step kept through a restart). `docs/specs/2026-12-02-decision-questionnaire.md`
decision 12 and `docs/specs/2026-12-05-resume-agents-after-restart.md` decision 4: notes pointing
here.
