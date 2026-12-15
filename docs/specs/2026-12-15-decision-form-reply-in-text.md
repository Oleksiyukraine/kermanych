# «Анкета рішень»: a message instead of the form gets a reply in text, not the next form

- **Date:** 2026-12-15
- **Branch:** `feature/reduce-decision-questionnaire-prompts`
- **Origin:** the operator: «Чому агент так настирно пропонує анкету рішень? Навіть після того як я
  попросив його дати просту відповідь».
- **Builds on:** `2026-12-02-decision-questionnaire.md` (decision 7),
  `2026-12-08-answer-before-form.md`.

## Goal

When the operator writes a message in place of the form, the agent replies to it in text the
operator can read, and does not open the next form in the same turn. Findings and explanations
are written as text, not packed into a form's questions.

## Context

The reported session (`fs-back-end`, branch `feature/fix-vanil-bonus-accrual-history`, omp session
`01a279d9-d3d0`) finished an investigation and, without writing a conclusion, opened a form of
three questions whose `question` fields carried the findings («**Факт:** …»). Then, twice:

1. The operator wrote instead of the form («Ще менеджер додав: …»): the agent ran three queries
   and opened the same form again, with no text in between.
2. The operator wrote «Дай коротке пояснення в чому проблема»: the agent thought for 30 s and
   opened a shorter form whose headers point at numbered items («(п.1)», «(п.2)») that exist only
   in its thinking. No text reached the operator.

What drives it:

- The tool result for a message (`decisionMessageResultText`, `packages/core/src/decision-questionnaire.ts`)
  ended with «Answer the message; if a decision is still open, ask again.» — the agent is still in
  its turn, so it does both at once, and an «answer» in thinking satisfies it.
- The tool description (`packages/core/src/decision-tool.ts`) repeated it («answer it, and ask
  again if a decision is still open») and said «Use it whenever the operator has to choose,
  instead of asking in plain text and ending your turn». The answer-first rule of
  `2026-12-08-answer-before-form.md` named «a question the operator asks you»; «Дай коротке
  пояснення» is a request, not a question.
- Nothing told the agent that the form is not a place for a report, nor that the operator does not
  see its thinking.

## Decisions

1. **The message result closes the turn.** If the message settles the decisions, the agent acts on
   it; otherwise it replies in plain text and ends its turn. A form again in the same turn only
   when the message asks for new or changed options; a decision still open goes into a form after
   the operator's next message.
2. **The tool description says the same**, and adds: the form asks, it does not report — findings,
   explanations and answers are text before the call, each question carries only the context
   needed to choose; the operator reads text, never thinking; a request (an explanation, a short
   answer) is answered like a question; after the operator asks for plain answers or no forms, the
   agent asks in plain text.
   *Rejected:* dropping «instead of asking in plain text and ending your turn» — it keeps
   independent questions in one form, the purpose of the feature (as in
   `2026-12-08-answer-before-form.md`).
   *Rejected:* a per-session switch that takes the tool away after such a request — the global
   switch exists («Налаштування → ШІ-провайдер»); the request in prose is enough for the agent.
3. **`deep-analysis` and `/ask` stay as they are**: they already say «answer a question in text
   first»; the loop came from the tool's own result text, which every session sees.

## Changes

- `kermanych/packages/core/src/decision-questionnaire.ts`: `decisionMessageResultText`'s last line.
- `kermanych/packages/core/src/decision-tool.ts`: three sentences in the `ask_decisions`
  description, one rewritten.
- `kermanych/README.md`, «Анкета рішень»: what the agent does with a message, what the description
  tells it.
- `docs/specs/2026-12-02-decision-questionnaire.md`, decision 7: a pointer to this document.

## Verification

- `kermanych/packages/core`: `tsc -p tsconfig.json` clean; `vitest run` on
  `decision-questionnaire.spec.ts`, `human-step.spec.ts` — 34 passed.
- `kermanych/apps/api`: `vitest run` on `questionnaire.spec.ts` (the message-instead-of-form
  result), `rpc-session.host-tools.spec.ts`, `human-step.spec.ts` — 17 passed.
- Not verified: how agents now behave after a message in place of the form. That shows only in
  later sessions' journals: an `ask_decisions` call right after a «did not fill in the form»
  result, with no text between them.

## Documentation impact

`kermanych/README.md`, «Анкета рішень»: the agent's reply to a message in place of the form, and
the description's rules on text versus the form.
