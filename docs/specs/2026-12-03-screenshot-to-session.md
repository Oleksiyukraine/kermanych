# «Знімок у сесію»: capture a screen area from any app straight into the agent's composer

- **Date:** 2026-12-03
- **Branch:** `feature/diagonal-gesture-screenshot-to-clipboard`
- **Source:** operator request («рух курсора навскоси → режим захвату як ⌘⇧4 → у буфер»), deep analysis.

## Goal

The operator's loop today, many times a day: take a screenshot of another app (⌘⇧4 saves a file),
copy the file, switch to Kermanych, find the agent's session, paste. The ask: one mouse motion
starts the area selection (the same crosshair as ⌘⇧4) and the result lands in the clipboard.

What the operator sees after this change, in the desktop app (macOS, Linux):

1. Working in any app, they press **⌘⇧2** or, holding **⌥**, flick the mouse diagonally from
   lower-left to upper-right.
2. The system crosshair appears; they select an area (Space switches to a window, Esc cancels).
3. The image is in the clipboard, Kermanych comes to the front on the agent session they opened
   last, with the image already attached to its composer and the cursor in the text field. They
   type a comment and press Enter. A native session (claude / codex / omp TUI) gets the file's
   path typed into its terminal input instead, without Enter.

Esc in step 2 cancels everything: nothing in the clipboard, Kermanych stays where it was.

Zero-code alternative noted to the operator: macOS already copies a selected area straight to
the clipboard with ⌃⇧⌘4, and ⌘⇧5 → «Параметри» → «Буфер обміну» makes the clipboard the default
for ⌘⇧4. The feature exists for the parts the system cannot do: a mouse trigger, and delivery
into the session.

## Context

- Desktop app = Electron 43 via Quasar (`apps/ui/src-electron/`), built for macOS arm64 (dmg/zip,
  signed, hardened runtime) and Linux x64 (AppImage). The web build has no global capture at all.
- Electron cannot see the mouse or keyboard outside its own window. `screen.getCursorScreenPoint()`
  gives the position without permissions, but not the modifier keys or buttons. Reading ⌥ and the
  stroke globally needs an input hook: `uiohook-napi` 1.5.5 (N-API, prebuilds for darwin-arm64 and
  linux-x64, dependency `node-gyp-build` only). On macOS it runs a CGEventTap and refuses to start
  without the **Accessibility** permission; on Linux it uses X11 (XRecord) and does not work under
  Wayland.
- `globalShortcut` (Electron) needs no permission on macOS and on X11. On Wayland it goes through the
  GlobalShortcuts portal [INFERENCE: Electron flag `GlobalShortcutsPortal`; implementation checks it
  on Electron 43 and the settings say when it is unavailable].
- macOS area selection: `/usr/sbin/screencapture -i -x <file>` — the same UI as ⌘⇧4. Spawned by
  Kermanych, it captures other apps' windows only with Kermanych's **Screen Recording** permission
  (without it the image holds the wallpaper and menu bar). The system's own ⌘⇧4 / ⌃⇧⌘4 need no app
  permission. Both permissions are tied to the app's code signature: the release and
  `pnpm dev:app` (stock `Electron.app`) are asked separately.
  [INFERENCE: macOS 15+ may re-confirm screen recording periodically; implementation records what
  it sees.]
- Linux has no single area-selection tool: `grim` + `slurp` (wlroots Wayland), `gnome-screenshot -a`,
  `spectacle -r`, `flameshot gui`, `maim -s` (X11).
- The app already has a mouse gesture: a counter-clockwise circle summons ЦУК, only inside the
  window (`lib/circle-gesture.ts` pure recogniser + `composables/useCircleGesture.ts`), toggled in
  «Налаштування → Загальне» (`kermanych.assistant.gesture`, default on). The keymap reference table is
  `KEYMAP` in `SettingsPage.vue` (section `app-keymap`).
- Images reach a managed session through `useImageAttach` (`KComposer` inside `KPanel`); paste,
  drag-drop, 📎. A native session takes no images from Kermanych; the session browser's element
  picks give it the screenshot's temp-file path in the text instead (`lib/browser-picks.ts`).
- The session the operator looks at is `selectedSessionId` in `stores/orchestrator.ts`, persisted
  across restarts (`savedSelection`).
- The menu-bar icon (`schedule-tray.ts`) exists only while a scheduled task is enabled.

## Decisions

1. **Triggers: a global shortcut and a mouse gesture, both.** Either one starts the same capture.
   *Rejected:* shortcut only (the operator wants a mouse motion); gesture only (Wayland has no
   gesture at all); doing nothing and using ⌃⇧⌘4 (no delivery into the session).
2. **The gesture is a flick with ⌥ held.** Hold ⌥ (alone: no ⌘ ⌃ ⇧), no mouse button, move the
   pointer quickly lower-left → upper-right; the capture starts when ⌥ is released (with ⌥ still
   down, the crosshair's drag would grow from the centre). Thresholds, tuned during implementation
   and pinned by tests of a pure recogniser like `circle-gesture.ts`: net move ≥ 120 px right and
   ≥ 120 px up, direction 45° ± 25°, within 500 ms, straightness (net / path length) ≥ 0.8, a 1 s
   cooldown. Needs `uiohook-napi` and Accessibility on macOS; X11 only on Linux.
   *Rejected:* screen corner → corner (operator's choice was the flick); a flick without a key
   (cannot tell it from a drag or a text selection — no button state without the hook).
3. **The gesture is on by default**, per machine, toggled in «Налаштування → Загальне» next to the
   ЦУК gesture. It is active only once the permission is granted (decision 6).
4. **The shortcut defaults to ⌘⇧2** (`CommandOrControl+Shift+2`, Ctrl+Shift+2 on Linux), next to
   the system's ⌘⇧3/4/5. It can be changed or cleared in «Налаштування → Загальне»; when another app
   holds it, registration fails and the setting says so. Both triggers appear in the keymap table.
5. **Delivery: clipboard, then the session.** The image always goes to the clipboard (paste it
   anywhere else). Then Kermanych comes to the front (restored if minimised, shown if hidden by the
   schedule tray mode), opens «Агенти» on the **last opened session** (`selectedSessionId`), even
   from another screen, and:
   - **managed session** — attaches the image to its composer (appended to anything already
     there; not sent) and focuses the text field;
   - **native session** — focuses the «Лог» terminal and types the PNG's path (shell-quoted, no
     Enter), as if the file were dropped on the terminal;
   - **no session to open** — only the clipboard, and a toast «Знімок у буфері обміну».

   *Rejected:* clipboard only (keeps the switch-find-paste steps); a session picker popping up by
   the cursor (a new floating window; more work); the composer on the current screen («Нова
   задача», ЦУК, Менеджмент) — harder to predict where the image lands.
6. **Permissions are asked only when the operator presses «Дозволити».** No system dialog appears
   on its own after the update. The «Знімок екрана» block in «Налаштування → Загальне» shows both
   permissions' state with a «Дозволити» button each: Accessibility (for the gesture;
   `systemPreferences.isTrustedAccessibilityClient(true)` + opening the Privacy pane) and Screen
   Recording (for the capture; a `desktopCapturer.getSources` probe registers the app with TCC,
   then the pane opens). Until Accessibility is granted the gesture is inactive. A ⌘⇧2 without
   Screen Recording lets macOS show its own prompt — the operator's deliberate action. Linux has no
   permissions.
7. **Platforms: macOS and Linux.** On Linux Kermanych picks the first installed tool: on Wayland
   `grim`+`slurp`, `gnome-screenshot`, `spectacle`, `flameshot`; on X11 `maim`, `gnome-screenshot`,
   `spectacle`, `flameshot`. None found → the setting lists what to install and the triggers do
   nothing but say so. The gesture is off on Wayland (the setting says why). The web build hides the
   whole block. The Linux branch is not verified live on this machine (no Linux host).
8. **No menu-bar item.** The schedule tray stays as it is.
9. **Files.** Every capture is a PNG in `<tmpdir>/kermanych-shots/`; native sessions need the file
   to stay. Files older than 7 days are removed at app start. Kermanych's own windows are not hidden
   from the capture.

## Changes

- `apps/ui/src-electron/screen-capture.ts` (new): one capture at a time; spawn the platform tool
  into a fresh PNG; exit without a file = cancelled; write the image to the clipboard
  (`clipboard.writeImage`), bring the window back (existing `bringBack`), send
  `kermanych:capture` `{ path, data, mimeType }` to the renderer. Linux tool detection as a pure
  function. Temp-folder cleanup at start.
- `apps/ui/src-electron/capture-triggers.ts` (new): `globalShortcut` registration from the saved
  accelerator; the `uiohook-napi` listener (started only when the gesture is on, the platform allows
  it and Accessibility is granted; stopped when switched off); a pure flick recogniser with tests.
- Settings that main needs before the renderer loads (accelerator, gesture on/off) live in
  `screen-capture.json` in `userData`, like `window-theme.json`; the renderer reads and writes them
  through the bridge.
- `electron-preload.ts`, `types/kermanych-bridge.d.ts`: `capture` bridge — settings get/set,
  permission state and requests, `onCapture`. Optional, like the other bridges, for a stale preload.
- Renderer: a capture handler (in the main layout) that selects the session, routes to «Агенти» and
  hands the image to the session's composer (a pending-image hand-off `KComposer` consumes) or the
  path to the native terminal; the toast otherwise. «Знімок екрана» block in «Загальне»; two rows in
  `KEYMAP`; uk/en strings.
- Packaging: `uiohook-napi` in the desktop build's production dependencies, unpacked from the asar
  (`asarUnpack`), provisioned in `beforePackaging` like `better-sqlite3`.
- Docs: README «Desktop app» gets a «Знімок у сесію» subsection (triggers, permissions, Linux tools);
  CHANGELOG entry at release time.

## Verification

- Unit (vitest): the flick recogniser (accepts the flick; rejects a held button, other modifiers,
  wrong direction, slow and curved strokes, cooldown); the Linux tool picker; path quoting for the
  terminal.
- `pnpm --filter @kermanych/ui` typecheck/lint.
- Live on macOS with `pnpm dev:app`: grant both permissions through the settings; ⌘⇧2 from another
  app → crosshair → select → clipboard holds the image, Kermanych in front, image in the last
  session's composer; ⌥-flick does the same; Esc cancels with no side effects; a native claude
  session gets the path and turns it into an image; on «Дошка» it switches to «Агенти»; with no
  session — toast only; gesture off → flick does nothing; changing the shortcut re-registers it.
- Measured during implementation: whether codex and omp TUIs turn a typed PNG path into an image
  (if not, the spec gets updated with what they do), and whether macOS re-asks Screen Recording.
- Linux: not verified live (stated in the PR).

## Documentation impact

README «Desktop app (macOS, Linux)» → new subsection; keymap table in Settings; CHANGELOG «New» at
the next release.
