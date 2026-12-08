# «Анкета рішень»: a question from the operator gets an answer, not a form

- **Date:** 2026-12-08
- **Branch:** `feature/fix-agent-choice-prompt-instead-of`
- **Origin:** the operator, from a session: «Я просто питаю агента конкретне питання а він мені
  замість відповіді дає обрати А, Б. Це нативна поведінка чи якісь налаштування керманича?»
- **Builds on:** `docs/specs/2026-12-02-decision-questionnaire.md` (the tool and its description),
  `2026-10-08-deep-analysis-task.md`.

## Goal

When the operator asks the agent a question («Тобто "Посіви в сезонах" це ті ж самі операції
тільки об'єднані за сезоном?»), the agent answers it in text. A form of options may follow, for
what is still open after the answer, but never in place of the answer.

## Context

The behaviour is Kermanych's, not omp's: managed sessions run `omp --mode rpc`, which has no ask
tool of its own; the form is Kermanych's host tool `ask_decisions`. Three of its instructions push
the agent toward the form and none tells it to answer first:

- the tool description (`packages/core/src/decision-tool.ts`): «Use it whenever the operator has
  to choose, instead of asking in plain text and ending your turn»;
- the «Глибокий аналіз» prompt (`packages/core/src/deep-analysis.ts`, step 2) and the
  `deep-analysis` skill (`packages/core/src/skills.ts`): «Interview the operator until every
  decision is settled».

In an interview, an operator's clarifying question reads as a sign that a decision is open, so the
agent skips the answer and sends the next form. In the reported session the turn held no text,
only `ask_decisions`.

## Decisions

1. **The rule goes into the tool description**, so it holds in every session that has the tool,
   not only in «Глибокий аналіз».
2. **The deep-analysis prompt and the default `deep-analysis` skill say it too**, in both
   questionnaire modes: the interview is where it happened, and the non-questionnaire mode can
   hit the same thing with a harness's own ask tool.
3. **The operator's library copy of `deep-analysis` is updated with `improve_skill`**, as in
   decision 13 of the questionnaire spec: the copy replaces the default, so a code-only change
   would not reach it.
   *Rejected:* removing «instead of asking in plain text» from the tool description: it is what
   keeps independent questions in one form, the purpose of the feature.

## Changes

- `packages/core/src/decision-tool.ts`: one sentence in the `ask_decisions` description.
- `packages/core/src/deep-analysis.ts`: one sentence in step 2, both variants.
- `packages/core/src/skills.ts`: one sentence in step 2 of the default `deep-analysis` skill.

## Verification

- `packages/core`: `vitest run` on `deep-analysis`, `skills`, `skill-improvements`,
  `decision-questionnaire` specs — 64 passed; `tsc --noEmit` clean.
- `apps/api`: `rpc-session.host-tools.spec.ts`, `questionnaire.spec.ts` — 9 passed.
- The operator's library copy of `deep-analysis` got the same sentence through `improve_skill`.
- Not verified: how often agents now answer first. That shows only in later sessions' journals
  (`ask_decisions` calls right after an operator message with a question and no text in the turn).

## Documentation impact

None beyond this document: the tool's description and the prompts are the agent-facing
documentation, and no command, setting or screen changed.
