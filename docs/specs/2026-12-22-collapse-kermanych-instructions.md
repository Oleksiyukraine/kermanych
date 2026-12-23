# Kermanych's own messages fold to one line in «Лог»

## Goal

When the operator presses «Створити ПР», adds a repository to the task, or Kermanych sends the
agent anything else of its own, the whole instruction lands in the session's «Лог» as if the
operator had typed it: often more than a screen of text that nobody reads and that buries the
conversation. Show these messages folded, with the full text one click away.

## Context

- `SupervisorService.sendAsKermanych` and `deliver(…, fromOperator=false)` send Kermanych's own
  prompts: «Створити ПР», «Закоміти», `repoAddedNotice` (an added repository), the docs and
  worktree-config turns, resume prompts, the «Петля після ПР» round, the minion time cap, a
  kept call's result, the watchdog's kill note. `deliverNow` echoed each into the transcript as a
  plain `user_text` row, the same as the operator's own message.
- The «Ревізор» and «Тестувальник» children open with a Kermanych prompt that includes the
  whole diff or the test plan; it was echoed the same way.
- `KRequestBlock` renders a block's `user_text` as its header and wraps it in full while the
  block is open — and the latest block is always open.
- After a wake or a restart the log is rebuilt from omp's history (`messagesToTranscript`). omp's
  RPC `prompt` takes no attribution, so the history alone cannot say who wrote a user message.
  Voice messages solve the same problem with a note at the front of the text (`voice-bridge.ts`).

## Decisions

1. **A mark on the text the child receives.** `kermanychMessagePrompt` puts one line in front:
   `[Kermanych instruction] Sent by Kermanych, the app that runs this session, not typed by the
   operator.` `messagesToTranscript` strips it and sets `from: "kermanych"`, so a rebuilt log
   folds the same rows. Rejected: a side table of sent texts keyed by hash — the text the child
   gets differs from the echoed one (a setup-failure paragraph goes in front), and a second store
   for one flag is more to keep in sync than a line of context. The line also tells the model
   the truth about who wrote the message.
2. **`user_text.from = "kermanych"`.** The live echo sets it in `deliverNow` (every
   `fromOperator=false` send), for a parked message (`ParkedMessage.kermanych`) and for the
   «Ревізор» / «Тестувальник» opening. The entry's `text` is the instruction without the mark.
3. **Folded to its first line.** `KRequestBlock` shows a «Kermanych» mark and the instruction's
   first non-empty line (`instructionHeadline`), one line whether the block is open or not.
   «Показати інструкцію (N рядків)» below the header opens the full text; «розгорнути все»
   opens it with the rest of the block's detail. A one-line instruction of up to 120 characters
   has no toggle: the header already shows it.
4. **The phone folds them too.** «Пульт»'s `TranscriptView` shows the row like thinking:
   «Інструкція Kermanych: <first line>», tapped to open. `instructionHeadline` comes from the new
   leaf export `@kermanych/core/kermanych-message`, so the phone bundle does not pull the core barrel.
5. **Native sessions are left alone.** Their «Лог» is the harness's own terminal, so the mark
   would only add a line to the pasted text.
6. **No migration of old history.** Messages sent before the mark existed still show in full.

## Changes

- `packages/core/src/kermanych-message.ts` (new): `KERMANYCH_NOTE`, `kermanychMessagePrompt`,
  `unwrapKermanychMessage`, `instructionHeadline`; exported from the barrel and as
  `@kermanych/core/kermanych-message`.
- `packages/core/src/types.ts`: `user_text` gains `from?: "kermanych"`.
- `apps/api/src/supervisor/supervisor.service.ts`: `userEntry(text, images, { voice, kermanych })`;
  `deliverNow` marks the text and the row of a `fromOperator=false` send; `ParkedMessage`
  carries `kermanych` (including a tester run restored after a restart); the «Ревізор» and
  «Тестувальник» openings are marked.
- `apps/api/src/supervisor/messages-to-transcript.ts`: unwraps the mark into `from: "kermanych"`.
- `apps/ui/src/components/kit/KRequestBlock.vue` + `i18n/{uk,en}`: the folded header and the toggle;
  `pages/KitGalleryPage.vue` shows it in section 06.
- `apps/remote/src/components/TranscriptView.vue`, `lib/i18n.ts`, `vite.config.ts`: the phone's fold.

## Verification

- `packages/core`: build; `test/kermanych-message.spec.ts` (wrap/unwrap round trip, no false
  match on a hand-typed `[Kermanych instruction]`, the headline), `chat-blocks`, `voice-bridge` — pass.
- `apps/api`: the whole suite, `vitest run --maxWorkers=4` — 169 files passed, 1 skipped.
  New `test/kermanych-message.deliver.spec.ts`: a «Петля після ПР» round reaches the child under
  the mark and shows as `from: "kermanych"` without it; a typed message stays unmarked; history
  rebuilds Kermanych's, typed and voice messages apart. Tests that pinned the exact text of
  Kermanych's prompts (resume, limit resume, minion time cap and hand-over, kept-call results,
  PR, trigger exemption) now expect it under the mark.
- `tsc --noEmit` (api), `vue-tsc --noEmit` (remote; ui — no errors besides the four
  `@kermanych/api` imports in `src-electron/`, which need the api's `dist/` and are unrelated).
- `apps/ui` i18n tests (completeness, compile, plural) and `apps/remote` tests — pass.
- Live preview, «UI-kit» (`/#/kit`), section 06: the open instruction block renders a 33 px
  one-line header «Kermanych · Open a pull request for this session's branch …»;
  «Показати інструкцію (5 рядків)» opens the full text, «Сховати інструкцію» folds it, and a
  click on the header collapses the block to its summary row.

Not verified: a real «Створити ПР» in a live agent session (the preview has no signed-in user
and no running agent), and the phone «Пульт» view, which was only typechecked and built.

## Documentation impact

`kermanych/README.md` → «Cloud tasks and local sessions», a paragraph «Kermanych's own messages
in «Лог»».
