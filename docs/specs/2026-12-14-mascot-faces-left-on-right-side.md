# Assistant character: turn round in the right half

- **Branch:** `feature/flip-leader-avatar-on-right-side`
- **Scope:** `apps/ui` only — `components/assistant/AssistantLauncher.vue`, `kermanych/README.md`.
- **Status:** a «Посіпака» card («Аватар керманича коли перетягуєш на праву сторону він повинен
  розвертатись вліво»), implemented without an operator in the loop.

## Goal

Since the character can be dragged anywhere (`docs/specs/2026-12-11-draggable-assistant-mascot.md`),
it can stand at the window's right side — still looking right, out of the window. The card asks it
to turn round and look left there.

## Context

Every drawing in `AssistantMascot.vue` looks right, into the app, because it was made to peek out
of the left edge. `AssistantLauncher.vue` places the launcher from `assistantMascotSpot` (shares of
the free room) or, while carried, from `dragAt`; nothing depended on which side it stood.

## Decisions

1. **Turns when its middle passes the window's middle.** `facesLeft` is `left > room.w / 2`, i.e.
   the launcher's centre is right of the viewport's centre. Docked at the left edge it never turns.
   Rejected: a narrow band at the right edge only (the card says «права сторона», and a
   character in the right half looking right looks away from the app).
2. **Turns while carried, not only after the drop.** Computed from `dragAt` too, so the operator
   sees it turn as it crosses the middle.
3. **Mirror the drawing, not the button.** `.mascot` gets `scaleX(-1)` with a 0.28 s transition;
   the button keeps its own transforms with the same function lists, so the hover tilt and the
   carry scale still interpolate (mixing `scaleX(-1)` into the button's transform would fall back
   to matrix interpolation and could spin it). The hover/carry tilt is mirrored
   (`rotate(6deg)`), and the «Відповів» dot moves to the other shoulder (`left: 6px`), so the
   whole pose is the mirror image.
4. **No new setting or stored value.** The side follows from the stored spot.

## Changes

- `AssistantLauncher.vue`: `spotAt` (shared by `spotStyle` and `facesLeft`), `facesLeft`, the
  `asst-launch--mirrored` class and its styles.
- `kermanych/README.md` → «ЦТ»: the character turns round in the right half.

## Verification

- `vue-tsc --noEmit` (apps/ui, after building the workspace deps): clean.
- Live preview (web, 1280×800), synthetic `PointerEvent`s on the launcher: carried to x = 512
  it had `asst-launch--held` without `--mirrored` and `.mascot` transform `none`; carried on to
  x = 1000 it gained `asst-launch--mirrored`, `.mascot` `matrix(-1, 0, 0, 1, 0, 0)` and the button
  `rotate(6deg) scale(1.08)`; dropped there, the screenshot shows the bot looking left; after a
  reload (stored `x ≈ 0.80`) it was still mirrored; dragged back to x = 400 it lost the class and
  the drawing's transform was `none` again.
- Not exercised: a real mouse drag, the Electron build, and the dot's position (no unread news in
  the preview).

## Documentation impact

`kermanych/README.md` → «ЦТ — the avatar's central terminal»: one sentence on turning round in
the right half.
