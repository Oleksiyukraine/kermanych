# «Анкета рішень»: the form says you can write to the agent instead

- **Date:** 2026-12-15
- **Branch:** `feature/add-questionnaire-free-reply-hint`
- **Origin:** the operator: «Часто буває так що в "АНКЕТА РІШЕНЬ" немає потрібних відповідей. І це
  для розробника виглядає як тупик. Він не хоче вибирати відповіді, не хоче давати свій варіант.
  Але як виявилось і що просто продовжити писати в чат не всім це інтуїтивно зрозуміло.»
- **Builds on:** `2026-12-02-decision-questionnaire.md` (decisions 7 and 8),
  `2026-12-05-decision-form-layout.md`.

## Goal

An operator whose answer is not among the options sees, on the form itself, that the way out is
a message to the agent.

## Context

A message from the composer while the form waits already replaces the form: the tool returns
«the operator wrote instead: …» and the agent answers it (decision 7); there is no «Скасувати»
(decision 8). Nothing on screen said so: the form showed options, «Свій варіант», «+ коментар»,
«Далі» and «Надіслати», and the composer kept its usual placeholder. The phone form
(`apps/remote`) was the same.

## Decisions

1. **A line over the form's action bar** (`KDecisionForm`): «Немає потрібної відповіді або питання
   незрозуміле? Напишіть агенту у полі повідомлення внизу — анкета закриється, а агент прочитає
   ваш текст і відповість.» Always shown, muted: the case is common, and a line that appears only
   after some trigger would not be found by the operator who is stuck.
2. **«Напишіть агенту» is a link that puts the caret in the composer**, so the hint is also the
   action.
3. **The composer's placeholder changes while a form waits** to «Або напишіть агенту своїми
   словами — анкета закриється», where the operator's eye goes when they decide to type.
4. **The line shows only where a composer takes the message** (`reply` prop: not merged, composer
   not disabled); the hint would point nowhere otherwise.
5. **«Пульт» gets the same line under the form's title**; its composer is right under the form.
   *Rejected:* a «Жоден не підходить» button that sends an empty answer — the agent would learn
   nothing about why, the same objection as to «Скасувати» (decision 8).
   *Rejected:* a new sentence in the `ask_decisions` description — the agent already handles a
   message in place of the form; the gap is the operator's, not the agent's.

## Changes

- `apps/ui/src/components/kit/KDecisionForm.vue`: `reply` prop, `reply` emit, the `.k-decision__reply`
  line with its link.
- `apps/ui/src/components/kit/KPanel.vue`: passes `reply`, focuses the composer on `reply`,
  the questionnaire placeholder.
- `apps/ui/src/i18n/{uk,en}/index.ts`: `kit.decisionForm.reply`, `replyLink`, `composerPlaceholder`.
- `apps/remote/src/components/QuestionForm.vue`, `apps/remote/src/lib/i18n.ts`: `question.formReply`.

## Verification

- `apps/ui`: `vue-tsc --noEmit` clean; `vitest run` on `decision-form`, `i18n-completeness`,
  `i18n-plural` — 46 passed.
- `apps/remote`: build (`vue-tsc --noEmit` + `vite build`) clean; `test/i18n.spec.ts` — 7 passed.
- Live preview, `#/kit`: the line shows over «Далі» / «Надіслати»; clicking «Напишіть агенту» puts
  the focus in that panel's composer, whose placeholder reads «Або напишіть агенту своїми словами —
  анкета закриється».
- Not verified: the phone form on a device (needs a paired phone); only its build and i18n test ran.

## Documentation impact

`kermanych/README.md`, «Анкета рішень»: the line over the buttons, the composer's placeholder and
the line on «Пульт».
