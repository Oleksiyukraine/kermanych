# «Анкета рішень»: an agent's independent questions in one form

- **Date:** 2026-12-02
- **Branch:** `feature/add-decision-questionnaire-form`
- **Origin:** the finding «Пропозиція фічі: «Анкета рішень»» from the scheduled «Аналіз конкурентів»
  run of 2026-12-02 (a «Глибокий аналіз» card).
- **Builds on:** `docs/specs/2026-10-08-deep-analysis-task.md`, `2026-11-02-voice-conversation.md`
  (decision 7), `2026-11-14-local-voice-dictation.md` (decision 8),
  `2026-11-24-mobile-remote-control.md`, `2026-11-09-minion-takeover.md`.

## Goal

The operator's most frequent action in a conversation is typing one digit or letter: 897 such
answers in 160 sessions of `~/.omp/agent/sessions`, 763 of them in «Глибокий аналіз», and in 604
of 635 cases where the agent named a recommendation the operator picked exactly it. Every one of
them is a full agent turn (median 140 s to answer, ~250k input tokens of context per turn).

An agent of a Kermanych session should put the independent questions of one step to the operator
as **one form**, each question with its options, their descriptions and the agent's
recommendation already selected, and get every answer back in one go.

## Context (measured on this machine, omp 19.4.1)

- **Managed sessions have no `ask` tool at all.** Kermanych spawns `omp --mode rpc`
  (`apps/api/src/rpc/rpc-session.ts:54`); omp creates `ask` only when the session `hasUI`
  (`canPromptUser ?? hasUI`), which is true in the TUI, `--mode rpc-ui` and ACP, not in `rpc`.
  A live `omp --mode rpc` asked to call `ask` answered «I don't have access to an "ask" tool».
  The 282 `ask` calls in the journals came from native (terminal) sessions. In «Керманич» the
  agent can only ask in prose, which is where the one-digit answers come from. The
  «ПОТРІБНЕ РІШЕННЯ» block (`KPanel.vue:78-147`) today serves only extension UI requests
  (`select` / `confirm` / `input` / `editor`).
- **omp's own `ask` is an HTML form since 19.1.0** («RPC hosts must handle the `ask` tool as one
  complete HTML-form `form` request»). Under `--mode rpc-ui` it arrives as
  `extension_ui_request {method: "form", html}`; the recommendation is only a `checked` radio and
  an option's description is part of its label text. Kermanych does not handle `form`
  (`INTERACTIVE_UI_METHODS`, `packages/core/src/status.ts:5`).
- **omp RPC has host-owned tools.** `set_host_tools {tools: HostToolDefinition[]}` registers tools
  the agent calls; each call reaches the host as `host_tool_call {id, toolCallId, toolName,
  arguments}` and completes with `host_tool_result {id, result: {content, details?}, isError?}`;
  an aborted call is withdrawn with `host_tool_cancel {targetId}`. Verified on a live
  `omp --mode rpc`: the agent called a registered `ask_decisions` with
  `questions[{question, options[{label}], recommended}]`, got the host's result and went on.
  **Order observed:** `host_tool_call` arrives *before* the tool's `tool_execution_start`.
- Native sessions (omp / claude / codex in their own TUI) already have their harness's form
  (omp's HTML form above the composer, claude's `AskUserQuestion`), answered in the terminal only
  (README «Native sessions»: «answering prompts outside the terminal» is not available).
- The rule «one question per message» lives in four places: the default skill `deep-analysis`
  (`packages/core/src/skills.ts:374`), `deepAnalysisPrompt` step 2
  (`packages/core/src/deep-analysis.ts`), the helper `/ask` «Питай, не вгадуй»
  (`packages/core/src/helpers.ts:184`) and `README.md:472`. The operator's own library copy of
  `deep-analysis` (longer than the default) overrides the default.
- The current decision block, for reference:
  `docs/design/2026-12-02-decision-questionnaire/screens/decision-block-current@640.png`.

## Decisions

1. **Managed «Керманич» sessions only.** Native sessions keep their harness's own form; the
   changed `deep-analysis` skill reaches them too (the deep-analysis wrapper goes into a native
   launch), and tells them to batch questions in their harness's ask tool.
   *Rejected:* the tool for native sessions through the `kermanych` MCP server — a second
   mechanism beside the harness's own form, answered in the terminal anyway.
2. **Transport: a Kermanych host tool `ask_decisions` registered with `set_host_tools`.**
   Sessions stay on `omp --mode rpc`. The arguments are structured, so the form, «Пульт» and the
   voice read the same data without parsing.
   *Rejected:* `--mode rpc-ui` with omp's HTML `ask` — Kermanych would parse and safely render
   agent-authored HTML (tables, images, mermaid, `<booldeck>`), the recommendation is only
   `checked`, and `hasUI` would flip for every managed session, letting other tools and
   extensions open dialogs. *Rejected:* an MCP tool on the `kermanych` server — a `tools/call`
   held open over HTTP for as long as the operator takes (fetch and Node server timeouts), with
   nothing gained for managed sessions.
3. **Which sessions get the tool:** every agent session with an operator — ordinary tasks,
   «Глибокий аналіз», «Синергія», Тестувальник, Ревізор, research chats and review branches. Not a
   «Посіпака» run and not a scheduled run in flight (the same `unattended` rule in `spawnOpts`
   that already turns `ask` off; a scheduled run the operator reopened after its end gets it),
   not the Менеджмент / ЦУК chats (`rpc-chat-pool.ts`, no operator surface), and — changed during
   implementation — not a discussion branch: it runs `--no-tools` and its system append
   (`DISCUSSION_NO_TOOLS_APPEND`) tells the model it has no tools at all, so one tool there would
   contradict its own instruction.
   *Rejected:* «Глибокий аналіз» only — 134 of the 897 one-digit answers were in other sessions.
4. **Where it shows:** at the end of the log, in place of the «ПОТРІБНЕ РІШЕННЯ» block, with the
   same accent strip, scrolling with the log; the log follows it the way it follows the block now.
   *Rejected:* pinned between the log and the composer — at 640 px it takes half of the log.
5. **A question's look and the free text.** Each question shows its header, its text and its
   options as radios, each option with its description under the label; the recommended option is
   preselected and marked «рекомендовано». Under the options, a field «Свій варіант / коментар»:
   text typed there **does not** clear the selection and goes along with the chosen option. The
   last radio, «Свій варіант», answers with the field's text alone.
   *Rejected:* free text replacing the choice (omp's «Other») — «2, але без міграції» (173 such
   answers in the journals) would need the option retyped.
6. **One button: «Надіслати».** It sends every answer as the form stands; on an untouched form
   that is «accept every recommendation» in one click.
   *Rejected:* «Прийняти всі рекомендації» (the finding's acceptance criterion) — it duplicates
   «Надіслати» on a preselected form, and «let the agent decide the rest itself» already exists as
   `/minion` and the «Посіпака» header button (`2026-11-09-minion-takeover.md`).
7. **A message from the composer while the form waits replaces the form.** The form closes, the
   tool returns «the operator did not fill in the form and wrote instead: <text>», and the agent
   answers that text (asks again, reshapes the questions; since
   `2026-12-15-decision-form-reply-in-text.md` it replies in text and ends its turn, and asks again
   only after the operator's next message). The message shows in the log as the
   operator's ordinary message. Same as omp's TUI form. The same holds for a message from «Пульт»
   and for a voice phrase that is not «надсилай» (decision 9).
   *Rejected:* a blocked composer (no way to ask the agent what question 2 means); today's queued
   `steer` (the agent never sees the message until the form is sent).
8. **No «Скасувати».** The way out of a form is a message (decision 7) or ■.
   *Rejected:* a cancel without a reason — the agent is left guessing, possibly taking its own
   recommendations.
9. **Voice.** The voice conversation reads each question with its header and recommendation; a
   phrase «надсилай» / «приймаю» (and close equivalents) sends the form as it stands on screen;
   any other phrase goes to the agent as a message and so replaces the form (decision 7).
   Dictation writes into the composer as usual; per-question picks are made on screen only.
   *Rejected:* full per-question answering by voice («перше — два, друге — …») — a new
   multi-question parser whose likeliest error is attaching a number to the wrong question;
   announcing only.
10. **«Пульт» shows the full form**: every question with the option descriptions, the
    preselected recommendations, «Свій варіант / коментар» and «Надіслати», answered through the
    same `/answer` route; a message from the phone replaces the form (decision 7).
    *Rejected:* «needs attention» plus «Надіслати як є» only — the typical «2, але без міграції»
    would be impossible away from the computer.
11. **Limits, enforced in the tool's JSON schema and again by Kermanych:** 1–6 questions per
    call, 2–4 options per question, single choice. `recommended` is required and must index an
    option. An invalid call returns a tool error naming the field, before the operator sees
    anything. *Rejected:* 1–4 questions with `multiSelect` (Claude's shape) — a wave of
    «Глибокий аналіз» often holds more than four independent questions, and no recorded answer
    needed several options at once; 1–6 with `multiSelect`.
12. **A stopped child takes its pending form with it.** App quit, a crash or a respawn
    (`/minion`) ends the pending host call; nothing is persisted, as with today's decision block
    (`pendingUiRequest` lives in memory). The tool description and the skill say: if
    `ask_decisions` was interrupted, ask again. **Measured** (omp 19.4.1, a live `--mode rpc`
    child stopped while the call waited, then a new child with `switch_session` on its file): omp
    writes the call's result as an error, «RPC client disconnected before host tool execution
    completed», into the history; the resumed child has `ask_decisions` again and asks anew.
    *Rejected:* persisting the form in SQLite and delivering late answers as a message — a second
    delivery path for a rare case.
    *Changed on 2026-12-16* (`2026-12-16-persist-decision-questionnaire.md`): the recount showed
    a restart cutting 11 of 116 forms, 5 of the 21 that waited an hour or more. A form open when the
    app quits or crashes is now kept on the row and shown again after the start; the answer goes to
    the agent as a message. A child stopped while the app runs still takes its form with it.
13. **The rule changes in code and in the operator's library copy.** The four places above get:
    independent questions of one level of the decision tree go into one `ask_decisions` call;
    dependent ones follow as the next wave; without `ask_decisions` (native sessions), use the
    harness's ask tool with several questions in one call; back to one question at a time when the
    operator asks for it. The operator's copy of `deep-analysis` is updated with `improve_skill`
    (the operator is notified and can roll it back).
    *Rejected:* code only — the operator's own sessions would keep asking one at a time.
14. **The «fewer one-digit answers in 2 weeks» criterion is checked by a recount, with the method
    written here, no script in the repository** (see «Measurement»).
    *Rejected:* a committed `scripts/decision-answers-stats.ts` — an analytics tool bound to one
    machine's `~/.omp`; dropping the criterion.

### Defaults taken without a separate question

- **What the agent gets back** (the host tool result, English frame, the operator's words
  verbatim), one line per question in question order:
  `1. <header> — «<label>» (your recommendation) — comment: <text>`;
  `2. <header> — own answer: <text>`; a changed pick reads `«<label>» (not your recommendation)`.
  `details` carries the same as data: `{answers: [{id, option?, recommended, text?}]}`.
- **The tool's fields** (`ask_decisions`): `questions[]` of `{id, header (≤ 40 chars), question,
  options[] of {label, description}, recommended}`. Its description is the agent's whole
  instruction (like `report_finding`): when to batch, that the recommendation is preselected,
  the limits, decision 7's message case, decision 12's re-ask. The agent writes the fields in the
  operator's agent communication language, resolved like the findings tools.
- **Keyboard:** native radio keys inside a question; ⌘Enter / Ctrl+Enter sends from anywhere in
  the form.
- **Async states** (README → Design → Async states): «Надіслати» is `useAsyncAction`, locked
  until the session update clears the form (the `pending` primitive the decision block uses now,
  `AG23` in `2026-10-21-async-feedback.md`).
- **Attention:** while the form waits the session is `waiting_input` with a `pendingUiRequest`,
  so «Агенти», the dock, the ЦУК digest, notifications and «Пульт»'s «потребує уваги» need no
  change of their own.
- Extension UI requests (`select` / `confirm` / `input` / `editor`) keep the current block.

## Design of the change (as built)

- **core**
  - `types.ts`: `DecisionOption`, `DecisionQuestion`, `DecisionAnswer`; `RpcExtensionUIRequest`
    gains `method: "questionnaire"` with `questions` (built by the api from a host call, never sent
    by omp); `RpcExtensionUIResponse` gains `{id, decisions: DecisionAnswer[]}`, posted through the
    existing `/answer` route and never written to omp. `RpcEvent` gains `host_tool_call` /
    `host_tool_cancel`.
  - `status.ts`: `questionnaire` in `INTERACTIVE_UI_METHODS`.
  - new `decision-questionnaire.ts` (no runtime imports, so «Пульт» takes it through the
    `@kermanych/core/decision-questionnaire` subpath): the limits, `readDecisionQuestions(args)`,
    `decisionDefaults`, `decisionAnswersValid`, `decisionResultText`, `decisionMessageResultText`
    (decision 7), `isQuestionnaire`.
  - new `decision-tool.ts`: `askDecisionsTool(language)` — the host tool definition (description,
    JSON schema with the limits); apart because it reads the agent language.
  - `voice-bridge.ts`: `delegationAction(utterance, pending, draft?)` and `describeUiRequest` for a
    questionnaire (decision 9).
  - `i18n-codes.ts`: `questionnaire_closed`, `questionnaire_invalid`.
  - `skills.ts` (`deep-analysis`), `deep-analysis.ts`, `helpers.ts` (`ask`): decision 13's rule.
- **api**
  - `agent-runtime.ts` / `rpc-session.ts`: `RuntimeLaunchOpts.hostTools`, registered with
    `set_host_tools` after `ready` (awaited, so the first prompt already sees the tool) and again
    after every `switch_session`; `hostToolResult(callId, content, {isError, details})`.
  - `supervisor.service.ts`: `spawnOpts` adds `askDecisionsTool` to `hostTools` (decision 3). On
    `host_tool_call`: an invalid call is answered at once with `isError` and the reason; otherwise
    `Live.questionnaire` remembers `{callId, toolCallId, questions}` and, on that tool's
    `tool_execution_start`, a synthesized `extension_ui_request {method: "questionnaire"}` goes
    through `onRpcEvent`, so the session is `waiting_input` with `pendingUiRequest`. Frames of
    tools the agent ran in parallel with `ask_decisions` keep it there: only the form's own end
    frame or `agent_end` take the session off `waiting_input`. `answerUi`
    with `decisions` checks them (`questionnaire_closed` / `questionnaire_invalid`) and answers the
    host call with `decisionResultText`. An operator message delivered while the form waits
    (`deliverNow`, any surface) answers the host call with `decisionMessageResultText` and its
    images instead of a `steer`. `host_tool_cancel`, the tool's end frame and `agent_end` drop the
    pending form.
  - `remote-phone.ts`: `/answer` reads `decisions` field by field.
- **ui**: `KDecisionForm.vue` in `KPanel.vue`; the form's draft in a store the voice store reads;
  `stores/voice.ts`; `KitGalleryPage.vue`; `i18n/{uk,en}`.
- **remote**: `QuestionForm.vue` renders the questionnaire (decision 10); `vite.config.ts`
  pre-bundles the new core subpath.
- **docs**: README — the «Глибокий аналіз» paragraph, a new «Анкета рішень» paragraph, and the
  «Пульт», voice conversation and dictation paragraphs.

## Verification

- core `test/decision-questionnaire.spec.ts`: the call's limits and every refusal reason, the
  defaults, answer validity, the form's edits (a comment kept across a pick, «Свій варіант» needs
  text), the result text, and the voice «надсилай» / message split. With the touched core specs
  (voice-bridge, i18n-codes, status, helpers, skills, deep-analysis): 7 files, 80 tests passed.
- api `test/questionnaire.spec.ts` (supervisor with a fake child): the tool is registered for an
  operator's session and not for an unattended one; a host call then its tool start leaves the
  session `waiting_input` with the questions; `/answer` completes the call with the expected
  text and the tool's end clears the request; a second answer is `questionnaire_closed`; an
  incomplete one is `questionnaire_invalid`; a composer message replaces the form and is not
  steered; an invalid call gets an `isError` result and no form. `test/rpc-session.host-tools.spec.ts`
  (a fake omp binary): `set_host_tools` precedes the first prompt and follows a `switch_session`;
  the `host_tool_result` frame shape. `test/remote-server.spec.ts`: the phone's `decisions` are
  rebuilt field by field, a malformed one is refused. With the neighbouring specs (rpc-session,
  compact/helpers delivery, minion, chat/branch runtime, management, cuk): all green.
- ui `test/decision-form.spec.ts`, `test/voice-store.spec.ts` (two new cases),
  `test/i18n-completeness.spec.ts`, `test/composer-dictation.spec.ts`: 37 passed; remote vitest:
  38 passed. Neither vitest loads `.vue` files, so the form is tested through its store and
  helpers.
- `tsc --noEmit` (api), `vue-tsc --noEmit` (ui, remote): clean.
- Live omp (19.4.1, `anthropic/claude-haiku-4-5`) through the real `RpcSession` with
  `hostTools: [askDecisionsTool()]`: the agent called `ask_decisions` with two valid questions;
  the child was stopped mid-call and resumed (decision 12's measurement); the resumed child asked
  again, and `decisionResultText` reached it as the tool's result.
- Live preview, «Kit» page: the form renders at 640 px
  (`docs/design/2026-12-02-decision-questionnaire/screens/questionnaire@640.png`); an empty
  «Свій варіант» disables «Надіслати» with the hint; ⌘Enter sent the expected `decisions`.
- Not verified: a whole session in the preview (no signed-in workspace or project there), the
  phone layout in a browser, and the voice conversation with GPT-Live.

## Measurement (decision 14)

Baseline (from the finding): journals `~/.omp/agent/sessions/*/*.jsonl` without paths containing
`private-tmp`, `-tmp` or `schedule`; a «choice answer» is a human message matching
`^(варіант )?([1-9]|[A-DА-Г])[.)]?$` in full; 897 answers in 160 sessions, median 5 per session
with such answers, 763 in «Глибокий аналіз» sessions.

Recount two weeks after the change lands, over sessions started after it, by the operator's
scheduled analysis or a one-off run:

- the same choice-answer count per «Глибокий аналіз» session (median, p90);
- **answer turns per session:** choice answers in chat **plus** completed `ask_decisions` calls
  (each counts as one turn), against the baseline median of 5;
- questions per `ask_decisions` call, and the share of answers equal to the recommendation.

The criterion holds when the median of answer turns per «Глибокий аналіз» session is below 5.

## Documentation impact

`kermanych/README.md`: «Глибокий аналіз» (the interview now batches questions into a
questionnaire), the decision block / «Пульт» / voice paragraphs (the questionnaire and how to
answer it).
