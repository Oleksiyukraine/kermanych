// The capture gesture (docs/specs/2026-12-03-screenshot-to-session.md, decision 2): with ⌥ held
// alone and no mouse button, one quick straight flick from lower-left to upper-right. The flick
// arms the gesture; releasing ⌥ fires it, so the crosshair that follows is not dragged with ⌥
// down (macOS grows the selection from its centre then). Pure — fed the global input hook's
// samples — so its thresholds are pinned by a spec without a hook or a screen.
//
// Every candidate start inside the last `windowMs` is judged against the newest sample, so a
// wander with ⌥ held before the flick does not spoil it. Each condition rejects one motion that is
// not the flick:
//   - another modifier or a button held: a ⌥-drag, a ⌘⌥ shortcut — the stroke resets outright;
//   - a pause (`gapMs`): two unrelated movements are not one stroke;
//   - `minDist` on both axes: a twitch, or a move that is only sideways or only upward;
//   - the angle band: a steep or a flat line is not the diagonal;
//   - `straightness` (net distance / path length): a scribble that happens to end up-right.
// Screen y grows downward (CoreGraphics and X11 alike), so «up» is a decreasing y.

export type FlickSample = {
  x: number;
  y: number;
  t: number;
  // ⌥ is down, and nothing else is: no ⌘ / ⌃ / ⇧, no mouse button.
  altOnly: boolean;
};

export const FLICK_GESTURE = {
  windowMs: 500,
  gapMs: 150,
  minDist: 120,
  // Degrees from the horizontal: 45 ± 25.
  minAngle: 20,
  maxAngle: 70,
  straightness: 0.8,
  cooldownMs: 1000,
} as const;

export type FlickRecognizer = {
  // One pointer sample. Arms the gesture when it completes a flick.
  move(p: FlickSample): void;
  // ⌥ went up at `t`: true when an armed flick fires now.
  altUp(t: number): boolean;
  // Anything that breaks the stroke and disarms it: a click, another key.
  reset(): void;
};

export function createFlickRecognizer(opts: Partial<typeof FLICK_GESTURE> = {}): FlickRecognizer {
  const o = { ...FLICK_GESTURE, ...opts };
  let points: FlickSample[] = [];
  let armed = false;
  let quietUntil = -Infinity;

  function reset(): void {
    points = [];
    armed = false;
  }

  function completes(): boolean {
    const end = points[points.length - 1]!;
    let path = 0;
    for (let i = points.length - 2; i >= 0; i--) {
      const a = points[i]!;
      const b = points[i + 1]!;
      path += Math.hypot(b.x - a.x, b.y - a.y);
      const dx = end.x - a.x;
      const up = a.y - end.y;
      if (dx < o.minDist || up < o.minDist) continue;
      const angle = (Math.atan2(up, dx) * 180) / Math.PI;
      if (angle < o.minAngle || angle > o.maxAngle) continue;
      if (Math.hypot(dx, up) / path >= o.straightness) return true;
    }
    return false;
  }

  return {
    move(p) {
      if (!p.altOnly) return reset();
      const last = points[points.length - 1];
      if (last && p.t - last.t > o.gapMs) points = [];
      points.push(p);
      while (points.length > 1 && p.t - points[0]!.t > o.windowMs) points.shift();
      if (!armed && p.t >= quietUntil && points.length > 1 && completes()) {
        armed = true;
        points = [];
      }
    },
    altUp(t) {
      const fire = armed && t >= quietUntil;
      reset();
      if (fire) quietUntil = t + o.cooldownMs;
      return fire;
    },
    reset,
  };
}
