# Composer: prompt history and word completion

- **Date:** 2026-12-14
- **Branch:** `feature/explain-input-autocomplete-history`
- **Scope:** `apps/ui` (composers, `lib/prompt-history.ts`, `lib/word-prediction.ts`, a history
  picker, i18n, the keymap sheet), `apps/api` (`RpcSession`, `SupervisorService`, two session
  routes), `kermanych/README.md`.
- **Status:** asked by the operator on 2026-12-13: «В omp коли я друкую то "термінал" дає мені
  "підказки"/"автодоповнення". Також можна переглядати повідомлення які були перед цим. Поясни як
  це працює. І чи можна додати таке в керманич?», then «Так. Починай реалізацію» for the first two
  of the three omp mechanisms (history, word completion).

## Goal

In omp's own terminal UI typing gives grey inline completions of the current word, and ↑ / ↓ /
Ctrl+R bring back earlier prompts. The Kermanych composer has neither: a prompt sent a minute ago
has to be retyped or copied out of the log. Bring both into Kermanych's composers.

## Context

- **omp.** Prompt history is a SQLite table (`~/.omp/agent/history.db`, `history` + FTS5); ↑ on the
  first line recalls older prompts, ↓ on the last line newer ones and finally the draft, Ctrl+R
  searches. Word completion (`spelling.autocomplete`: n-gram learned from prompt history, an
  on-device SmolLM, or the macOS dictionary) draws the rest of the word as ghost text; Tab takes
  it with a space, → without. A third mechanism, `composer.predictions`, asks the model for the
  whole next message after each turn — an extra billed request per turn.
- **omp RPC.** `predict_word { text, cursor } → { suffix }` and `predict_word_feedback { text,
  cursor, suggestion, accepted }` exist for hosts that draw their own input box (`omp://rpc.md`,
  «Word prediction»). omp applies the terminal editor's gates (caret at the end of its line,
  ending a prose word; code, paths and slash commands get nothing), keeps one engine request in
  flight per session and answers a replaced one `null`. The first request may take seconds (up to
  ~2 min) while the shared prediction daemon starts; failures should read as «no ghost text».
  Next-message predictions have no RPC command.
- **Kermanych.** `KComposer` (agents, research, «Синергія» — through `KPanel`) and
  `AssistantComposer` (ЦУК, Менеджмент) already open Хелпери on `/` and a file picker on `@`, and
  keep per-target drafts (`lib/drafts.ts`). Nothing recalls sent prompts or completes words.
  Sessions run `omp --mode rpc` (`apps/api/src/rpc/rpc-session.ts`).

## Decisions

1. **History is Kermanych's own, device-local list, shared by every composer.**
   `localStorage` key `kermanych.promptHistory`, newest first, at most 200 entries; a prompt sent
   again moves to the top instead of repeating; a prompt over 8 000 characters (pasted logs) is
   not kept. Since 2027-01-02 the key ends with the user id
   ([isolate-account-data-on-switch](./2027-01-02-isolate-account-data-on-switch.md)).
   Recorded when the composer sends (Enter, the send button, dictation's auto-send).
   - Rejected: reading omp's `history.db`. It is omp's private file, the api would have to open
     another program's SQLite under its lock, and it would mix in prompts typed in terminals.
   - Rejected: per-session history. The prompt you want again is usually one you sent to another
     agent; omp's own history is global too.
2. **↑ recalls only with the caret at the very start, ↓ only at the very end.** Mid-text the
   arrows move the caret as always, so a multi-line draft stays editable. In a one-line draft the
   first ↑ moves the caret to the start (the browser's own move), the second one recalls. A recalled
   prompt puts the caret at its start, so ↑ keeps walking back; ↓ puts it at the end, and ↓ past the
   newest entry returns the draft that was there before browsing. Editing a recalled prompt ends the
   browse: the edited text becomes the draft the next ↓ returns to.
3. **Ctrl+R opens a search panel over the history** (shaped like the Хелпери panel): every word of
   the filter must appear, case-insensitive; Enter or a click replaces the draft with the entry,
   Ctrl+R / ↓ move to the next match, Esc closes. `Ctrl`, not `⌘`: ⌘R reloads the window, and it is
   the same chord as in omp and shells. Matched by `code`, so it works on the Ukrainian layout.
4. **Word completion comes from the session's own omp child through `predict_word`.** Only in
   `KComposer` of a managed session whose child is running; a dormant session is not woken for it
   (the api answers `null`), a native session has no RPC child and gets none. The assistants'
   composers get history but no completion: their omp children are per-turn chat pools without a
   session id to address.
5. **Request only when it can answer.** After the operator types (not after a recall, a dictated
   phrase or a restored draft), 120 ms after the last keystroke, with the caret collapsed at the end
   of the whole text and the text ending in a letter or digit. A reply is drawn only if the text and
   caret are still what was asked about. Any failure is silent: the documented contract says so, and
   a toast per keystroke would be noise. No spinner either — ghost text is a passive hint, not an
   operation the operator started.
6. **Accepting and rejecting, as in omp.** Tab takes the suggestion with a space, → without; Esc
   hides it. Typing the next letters of the suggestion keeps the rest on screen. Feedback goes back
   to omp: `accepted: true` on Tab / → or when the operator typed the whole suggestion out,
   `accepted: false` when he typed something else or pressed Esc. Tab moves focus as before whenever
   no suggestion is shown.
7. **Ghost text is a transparent mirror over the textarea.** A `<textarea>` cannot style part of its
   text, so a layer with the same font, size, line height and wrapping repeats the text in
   transparent ink and draws the suffix in the muted colour after it, scrolled with the field.
8. **Next-message predictions are not part of this change.** No RPC command; it would be a billed
   model request after every turn of every session. Left for a separate decision.

## Changes

- `apps/api/src/rpc/rpc-session.ts`, `runtime/agent-runtime.ts` — `predictWord(text, cursor)`
  (resolves the suffix or `null`; a refused request is `null`; two-minute bound for the daemon's
  first start) and `predictWordFeedback(...)` (fire-and-forget).
- `apps/api/src/supervisor/supervisor.service.ts` — `predictWord` / `predictWordFeedback`: the live
  child only, never a respawn.
- `apps/api/src/http/sessions.controller.ts` — `POST /sessions/:id/predict-word { text, cursor }` →
  `{ suffix }`, `POST /sessions/:id/predict-word/feedback { text, cursor, suggestion, accepted }`;
  the body is validated (`cursor` an integer within the text).
- `apps/ui/src/lib/prompt-history.ts` — the store (`rememberPrompt`, `promptHistory`), the search
  (`searchHistory`) and one ↑ / ↓ step (`historyStep`).
- `apps/ui/src/composables/usePromptHistory.ts` — ↑ / ↓ in a textarea over that store.
- `apps/ui/src/components/kit/KPromptHistoryPicker.vue` — the Ctrl+R panel.
- `apps/ui/src/lib/word-prediction.ts` — the pure rules: when to ask, what typing into a suggestion
  leaves, what accepting writes. `composables/useWordPrediction.ts` — requests, staleness, feedback,
  keys.
- `apps/ui/src/components/kit/KComposer.vue` — history, Ctrl+R panel, ghost layer, `predict` prop
  (the session id whose omp answers). `KPanel.vue` passes it for managed sessions.
- `apps/ui/src/components/assistant/AssistantComposer.vue` — history and the Ctrl+R panel.
- `apps/ui/src/lib/api.ts` — `predictWord`, `predictWordFeedback`.
- i18n `uk` / `en` — `kit.historyPicker.*`, keymap rows; `pages/SettingsPage.vue` — the keymap sheet
  lists ↑ ↓, ⌃R and Tab / →.
- `kermanych/README.md` — «Design → Prompt history and word completion».

## Verification

- `tsc --noEmit` (apps/api) and `vue-tsc --noEmit` (apps/ui): clean.
- `vitest run test/prompt-history.spec.ts test/i18n-completeness.spec.ts` (apps/ui): 19 passed —
  the history's order, repeats, limits, restart and unreadable storage; search; the ↑ / ↓ steps;
  the prediction rules (when to ask, typing into a suggestion, Tab vs →).
- `vitest run test/rpc-session.spec.ts` (apps/api): 8 passed, including `predictWord` against a fake
  omp — the suffix, `null` for no guess, `null` for a refused request.
- `vitest run` of the api specs that load `SessionsController` (findings, session-env,
  supervisor.subagents, tool-detail-endpoint): 31 passed.
- omp 19.4.10, probed directly: `predict_word` over `omp --mode rpc` answered `"please fix the
  fail"` → `"ing"`.
- Live preview (`KERMANYCH_SEED=1`), «Агенти» → «Додати онбординг»:
  - history seeded with three prompts; draft «моя чернетка»: the first ↑ moved the caret to the
    start, the second recalled the newest prompt, the third the two-line one; End + ↓ went forward,
    the next ↓ brought «моя чернетка» back;
  - Ctrl+R opened the panel (the two-line entry marked «рядків: +1»), «старе пов» + Enter put
    «старе повідомлення» into the composer with the caret at its end;
  - with the session's omp child woken by ↻ (its worktree folder created by hand: the seed has
    none), typing «please fix the fail» drew «ing» in grey right after the text; typing «i» left
    «ng»; Tab gave «please fix the failing » with the caret at the end; «tes» + → gave «test»;
    Esc hid a suggestion and kept the text; Tab with no suggestion moved focus to «Хелпери»;
    `predict-word` and `predict-word/feedback` answered 201;
  - a dormant session's `predict-word` answered `{ "suffix": null }` and started no omp child; a
    `cursor` past the text answered 400;
  - ЦУК: ↑ in the empty field recalled the newest prompt, Ctrl+R opened the panel, Esc closed the
    panel and left the ЦТ window open.

Not verified:

- The Менеджмент assistant's composer: same `AssistantComposer` as ЦУК, not opened separately.
- Ghost text over a field scrolled past its height cap, and alignment on Linux fonts: only seen
  on macOS, one line.
- The first prediction while omp's daemon is still starting: the daemon was already up from the
  probe, so the long first wait was not observed.
- No message was sent in the preview (it would start a billed model turn), so recording on send
  is covered by the code path and unit tests only.

## Documentation impact

`kermanych/README.md` — new «Design → Prompt history and word completion» section; the in-app
keymap sheet («Налаштування → Гарячі клавіші») lists the new keys.
