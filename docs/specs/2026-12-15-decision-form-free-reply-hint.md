# «Анкета рішень»: the form leads to a message when no option fits

- **Date:** 2026-12-15
- **Branch:** `feature/add-questionnaire-free-reply-hint`
- **Origin:** the operator: «Часто буває так що в "АНКЕТА РІШЕНЬ" немає потрібних відповідей. І це
  для розробника виглядає як тупик. Він не хоче вибирати відповіді, не хоче давати свій варіант.
  Але як виявилось і що просто продовжити писати в чат не всім це інтуїтивно зрозуміло.»
- **Builds on:** `2026-12-02-decision-questionnaire.md` (decisions 7 and 8),
  `2026-12-05-decision-form-layout.md`.

## Goal

An operator whose answer is not among the options finds the way out in the form itself: a
message to the agent.

## Context

A message from the composer while the form waits already replaces the form: the tool returns
«the operator wrote instead: …» and the agent answers it (decision 7); there is no «Скасувати»
(decision 8). Nothing in the form led there: it offered options, «Свій варіант», «+ коментар»,
«Далі» and «Надіслати», and the composer kept its usual placeholder. The phone form
(`apps/remote`) was the same.

## Decisions

1. **«Жоден не підходить» in the action bar**, a ghost button beside «Далі» and «Надіслати». It names
   the operator's situation, not the mechanism, and puts the caret in the composer. It sends
   nothing and does not close the form, so decision 8 stands: the agent still gets a reason, the
   operator's message.
2. **The composer's placeholder changes while a form waits**: «Що не так з варіантами? Напишіть
   агенту — анкета закриється».
3. **Text in the composer makes the form step back**: the questions fade to 40 %, the bar's hint
   reads «Ваше повідомлення замінить анкету — агент отримає його замість відповідей», and «Жоден не
   підходить» goes away. The form stays usable; the focus back in it restores it in full (not the
   hover: right after the button the pointer is still over the form). Emptying the composer
   brings the form back.
4. **Only where a composer takes the message**: not on a merged session or with the composer
   disabled.
5. **«Пульт» does the same**: the button, the placeholder, the fade. Its bar puts the hint on its
   own line, since a phone's width holds three buttons, not a sentence beside them.

*Rejected:* a line of text over the buttons explaining the composer (the first version on this
branch) — the operator wants the form to lead to the action, not to describe it.
*Rejected:* «Жоден не підходить» sending an empty answer — the agent learns nothing about why,
the objection to «Скасувати» (decision 8).
*Rejected:* a new sentence in the `ask_decisions` description — the agent already handles a
message in place of the form; the gap is on the operator's side.

## Changes

- `apps/ui/src/components/kit/KDecisionForm.vue`: `reply` and `superseded` props, `reply` emit,
  «Жоден не підходить», the superseded hint and fade.
- `apps/ui/src/components/kit/KPanel.vue`: passes `reply` / `superseded` (the draft), focuses the
  composer on `reply`, the questionnaire placeholder.
- `apps/ui/src/i18n/{uk,en}/index.ts`: `kit.decisionForm.none`, `superseded`, `composerPlaceholder`.
- `apps/remote/src/components/{DecisionForm,QuestionForm,MessageComposer,SessionScreen}.vue`,
  `apps/remote/src/lib/i18n.ts`: the same on the phone (`drafting` from the composer,
  `composer.formPlaceholder`, `question.none`, `question.superseded`).

## Verification

- `apps/ui`: `vue-tsc --noEmit` clean; `vitest run` on `decision-form`, `i18n-completeness`,
  `i18n-plural` — 46 passed.
- `apps/remote`: `vue-tsc --noEmit` clean, `vite build` clean, `test/i18n.spec.ts` — 7 passed.
- Live preview, `#/kit`: «Жоден не підходить» stands beside «Далі» / «Надіслати»; clicking it puts
  the focus in that panel's composer with the new placeholder; a typed character fades the form
  and switches the bar's hint; deleting it brings the form and the button back.
- Not verified: the phone form on a device (needs a paired phone); only its type check, build
  and i18n test ran.

## Documentation impact

`kermanych/README.md`, «Анкета рішень»: «Жоден не підходить», the placeholder, the fade, «Пульт».
