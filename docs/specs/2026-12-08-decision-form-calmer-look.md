# «Анкета рішень»: the question's pane scrolls, the options calm down

- **Date:** 2026-12-08
- **Branch:** `feature/improve-survey-question-ui`
- **Builds on:** `docs/specs/2026-12-05-decision-form-layout.md` (the list and one open question).
- **Origin:** the operator: «При перемиканні запитань, додати анімацію прогортування секції з
  варіантами» and «вся секція з питаннями … виглядає не гармонійно. Може занадто виділена».

## Goal

1. Opening another question should read as moving through the form, not as a swap.
2. The form should sit in «Лог» as calmly as the blocks around it.

## Context

`apps/ui/src/components/kit/KDecisionForm.vue`, as of `2026-12-05-decision-form-layout.md`:

- The open question is a `<fieldset>` keyed by the question; opening another one replaces it
  in the same grid cell at once.
- The form is a box (surface, a 1px strong border, the 2px accent strip) and every option is a
  box of its own (1px strong border, radius 8px): three levels of frames, while «Лог» frames
  nothing else.
- Six accent marks at once: the strip, the «АНКЕТА РІШЕНЬ» head, the open row's number, the
  chosen option's border **and** its 6% accent fill **and** its number key, «рекомендовано» in
  accent, «Надіслати». `KBtn.vue` states the design-system rule: accent is for the primary
  action.
- The list marks its open row with `--k-surface2`; the options marked the chosen one with an
  accent frame: two different «this one» languages side by side.

## Decisions

1. **The question's pane scrolls.** A Vue `<Transition>` around the keyed fieldset, named by the
   direction: forward (`next`, a later question) the open one moves up 32px and fades in 160ms
   while the new one comes up from 32px below in 240ms; back (`prev`) the other way. Both share
   the grid cell while they pass; the cell clips vertically (`overflow-y: clip`, 4px of room for
   the edge rows' focus outlines), so the movement shows only inside the pane, like a scroll.
   With `prefers-reduced-motion` the two cross-fade in place.
   *Rejected:* sliding a whole question height (500 px and more over a quarter second reads as a
   jump); a horizontal slide (the list is vertical, the motion should follow it).
2. **The controls of the open question are looked up in its own fieldset.** While a question
   leaves, its fieldset is still in the DOM ahead of the new one, so focusing
   `.k-decision__radio:checked` in the whole form would land on the leaving question and the
   focus would be lost when it is removed. `focus()` searches the open fieldset (`detailEl`),
   and the form root only for «Надіслати».
3. **The options are a list, not cards.** No border; 8px 10px padding, `--k-r-sm` radius, the rows
   hang 10px into the form's padding so their text lines up with the question's (as the list's
   rows do); hover is half of `--k-surface2`, the chosen option is `--k-surface2` — the same tint
   as the open row of the list. Its number key stays the accent: one accent mark per column.
4. **«рекомендовано» is muted,** like «рек.» in the list: the agent's pick is a note.
5. **The form's frame stays.** The surface, the border, the accent strip and the uppercase head
   are shared with the decision block (`KPanel`) and «Крок для людини» (`KHumanStepCard`);
   changing them for the form alone would break the family. The action bar and its buttons
   (`KBtn`) stay too.

## Changes

- **ui** `KDecisionForm.vue`: the `<Transition>`, `direction` (a watch on the open index),
  `detailEl` and the scoped `focus()`; the stage's clip; the options', «рекомендовано»'s and the
  «Свій варіант» line's styles.
- **docs** `kermanych/README.md`, «Анкета рішень»: the pane scrolls; the options are a plain list.

## Verification

- `pnpm typecheck` (`vue-tsc --noEmit`) in `apps/ui`: clean. `test/decision-form.spec.ts`
  (the keys and the place in the form): 12 passed.
- **Live preview, «Kit»** (`/#/kit`, 1728×1100), the 5-question forms:
  - a row click from question 1 to 4: at 20 ms the old fieldset has
    `k-decision-next-leave-active` and the new one `k-decision-next-enter-active` at
    `translateY(32px)`, opacity 0; at 100 ms −9 px / 0.71 and +5 px / 0.47; at 450 ms one
    fieldset, no transform; the focus is on the new question's chosen radio;
  - from 4 to 2: `k-decision-prev-*`, the new question comes from above; focus on question 2;
  - <kbd>Enter</kbd> opens the next question with the focus on its radio; the digit after the
    last option picks «Свій варіант» and the caret lands in its field;
  - screenshots of the wide and narrow forms, dark and light themes: no box per option, the
    chosen one on the list's tint, «рекомендовано» muted.
- Not verified: the motion with `prefers-reduced-motion` switched on in the OS (the CSS only
  drops the transform), a real session's form in «Агенти» (the Kit renders the same component),
  «Пульт» (unchanged: its form has no animation).

## Documentation impact

`kermanych/README.md`, «Анкета рішень»: the question's pane scrolls when another question opens,
and the options read as a list with one accent mark.
