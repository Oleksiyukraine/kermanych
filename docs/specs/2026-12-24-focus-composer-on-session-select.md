# Opening a session puts the caret in its composer

## Goal

Card «Коли користувач вибирає сесію, фокус має автоматично ставитись в інпут»: after picking a
session the operator types at once, without a click in the field.

## Context

- «Агенти» and «Синергія» show the picked session in `KPanel`. Nothing moved the focus on a pick: it
  stayed on the clicked card. A native session already took it, because `KTerminalView` focuses its
  terminal when it mounts.
- The composer is disabled until the session's log has loaded, and a disabled field cannot take the
  focus.
- The window's ⌘ shortcuts (`AgentsPage.onDetailShortcut`, `MainLayout.onRowHotkey` and
  `onFileManagerHotkey`) do nothing while a text field has the focus. With the caret in the composer
  after every pick they would stop working.

## Decisions

1. `KPanel` does it, behind the `composerFocus` prop, when the session changes, when the composer
   unlocks and when the panel mounts. Rejected: a watcher in each page, the same code twice.
   «Агенти» and «Синергія» pass the prop. The focus waits for `nextTick`: a pick can also switch
   the detail from another tab back to «Лог», whose `v-show` unhides the panel at the end of that
   render, and a hidden field ignores `focus()`.
2. The focus is not taken from another text field or from an open dialog. A log can load late, and a
   session can be opened by something other than a click (ЦУК, a finished branch), so the operator
   may already be typing elsewhere.
3. A click on the card of the session that is already open puts the caret back too.
4. An empty session composer does not count as typing, so the ⌘ shortcuts keep working after a pick.
   ⌘⌫ (delete the agent) is the exception: in a field it clears the line, and held on it would open
   the delete dialog. It needs a click outside the field first.
5. A session waiting on a question also gets the caret in the composer, as the card says. «Відповісти»
   in the status line still leads to the question.
6. Not changed: the research panel (its window hands out the focus itself, and the arrow keys must
   stay on the curtain), the log of a test run, and «Пульт», where the focus would raise the phone's
   keyboard.

## Changes

- `apps/ui/src/components/kit/KPanel.vue`: `composerFocus`, `focusOpened()`; `focusComposer` is exposed.
- `apps/ui/src/pages/AgentsPage.vue`, `SynergyPage.vue`: pass the prop; «Агенти» handles decision 3.
- `apps/ui/src/lib/typing.ts` (new): `isField`, `isTyping`; used by the three shortcut handlers.

## Verification

- `apps/ui`: `vue-tsc --noEmit` passed; `typing.spec.ts` (new), `row-menu.spec.ts` and
  `composer-dictation.spec.ts` — 30 passed.
- Browser, live preview with seeded sessions:
  - a click on a card, then typing: the text landed in the composer; back on that session the draft
    was there with the caret after it;
  - the same with <kbd>Enter</kbd> on a focused card, a click on the card already open, and a session
    on «Синергія»;
  - the log delayed by 2.5 s: the caret arrived once it had loaded, and the list's search field,
    opened meanwhile, kept it;
  - «Зміни» open on one session, then a click on another whose log was already loaded: «Лог» opened
    with the caret in the composer (before the `nextTick` it stayed on the card);
  - six updates of the open session left the focus on a header button;
  - ⌘B opened «Файли» from the empty composer and did nothing with text in it; ⌘⌫ in the empty
    composer opened no dialog.
- Not verified: a native session (the seed has none; its focus code is unchanged), the packaged app,
  a session opened by a new task's launch, and an open dialog keeping the focus.

## Documentation impact

`kermanych/README.md`: a paragraph on the caret after «Focus mode», and the shortcuts' «while you
type» rule in «The sidebar row menu».
