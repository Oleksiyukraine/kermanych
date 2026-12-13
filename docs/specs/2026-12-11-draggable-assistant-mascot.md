# Assistant character: drag it anywhere

- **Branch:** `feature/add-draggable-leader-avatar`
- **Scope:** `apps/ui` only — `components/assistant/AssistantLauncher.vue`,
  `stores/assistant-overlay.ts`, i18n `uk` / `en`, `kermanych/README.md`. No api, core or cloud
  change.
- **Status:** a «Посіпака» card («Давай додамо можливість переміщати аватар керманича у будь яку
  точку»), implemented on this branch without an operator in the loop.

## Goal

The character that opens ЦТ (`docs/specs/2026-11-04-cuk-control-console.md`) is fixed to the
window's left edge, 108 px above the bottom, where it can sit over something the operator needs.
The card asks to let the operator move it to any point of the window.

## Context

- `AssistantLauncher.vue` renders the character as a `position: fixed` button at `left: 0;
  bottom: 108px`, 46 % hidden (`translateX(-46%)`), sliding out on hover, focus, news, a running
  turn or an open window. A click summons the window.
- Device-local screen preferences live in `localStorage` through `lib/persisted.ts`; the
  character's choice is `assistantMascot` in `stores/assistant-overlay.ts`.

## Decisions

1. **Drag with the pointer; a short press stays a click.** A press that travels less than 5 px
   still opens the window; a longer one carries the character (pointer capture, so a fast move
   does not lose it) and drops it where it is released. The click that ends a drag is swallowed.
   Rejected: a separate «move» mode or handle (an extra step for a 66 px button).
2. **Free anywhere, kept inside the window.** While carried and after the drop the character is
   clamped so all of it stays in the viewport. Off the edge it stands whole (no peek), tilting on
   hover like before; while carried it is slightly larger with a grabbing cursor.
3. **Dropped near the left edge, it docks again.** A drop whose left side is within 24 px of the
   edge puts it back on the edge, peeking out as before, at the height it was dropped. That is
   also the way back to the original look; no extra «reset» control.
4. **Stored as shares of the free room, on this machine.** `kermanych.assistant.mascot-spot`
   holds `{ x, y }` in 0…1 of (viewport − 66 px), so a resized window keeps the character inside
   and in the same corner. Nothing stored (or an unreadable value) is the old default spot;
   values outside 0…1 are clamped. Rejected: pixels (a smaller window would push it off screen);
   an account setting (a screen preference, like the character itself).
5. **No keyboard move.** Moving it is a mouse convenience; the keyboard reaches the window by
   ⌘K and the launcher by Tab, wherever it stands.
6. **Same layer as before (z-index 5001).** Dropped over the middle of the screen it also stands
   over the open window, as it stood over its left edge; the operator chose that spot.

## Changes

- `stores/assistant-overlay.ts`: `MascotSpot`, `parseMascotSpot`, persisted
  `assistantMascotSpot`.
- `components/assistant/AssistantLauncher.vue`: pointer handlers (`onGrab` / `onDrag` /
  `onDrop`, `onLauncherClick`), inline `left` / `top` from the spot, a window `resize` listener,
  `asst-launch--free` / `asst-launch--held` styles, `touch-action: none` and `user-select: none`.
- i18n `uk` / `en`: `cuk.launcherTip` adds «Перетягніть, щоб пересунути» / «Drag to move»;
  `settings.appGeneral.assistantMascotNote` mentions dragging.
- `test/mascot-spot.spec.ts`: the stored spot's round trip, clamping and unreadable values.

## Verification

- `vue-tsc --noEmit` (apps/ui): clean.
- `vitest run test/mascot-spot.spec.ts test/i18n-completeness.spec.ts
  test/runtime-messages.spec.ts`: 23 passed.
- Live preview (web build, 1280×800), with pointer events dispatched on the launcher: a drag
  to the middle moved it to `left: 600px; top: 226px`, whole (`asst-launch--free`), stored
  `{"x":0.494…,"y":0.307…}`, and the click that ended the drag did not open the window; after a
  reload it stood in the same place and a real click opened ЦТ; a 3 px jitter press opened the
  window and left the spot as it was; a drag back to x = 10 px docked it on the edge at the new
  height (`{"x":0,…}`, peeking class back). A stored `{x:1,y:1}` in a 700×500 viewport put it at
  634,434 — the bottom-right corner, inside.
- Not exercised: a real mouse drag (the browser tool has no drag; the handlers got synthetic
  `PointerEvent`s), touch screens, and the Electron build (no Electron-specific code changed).

## Documentation impact

`kermanych/README.md` → «ЦТ — the avatar's central terminal»: the character can be dragged
anywhere and docked back at the left edge.
