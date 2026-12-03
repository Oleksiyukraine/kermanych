import { describe, expect, it } from 'vitest';
import { createFlickRecognizer, type FlickSample } from '../src-electron/screen-capture/flick';
import { captureTool, type CaptureEnv } from '../src-electron/screen-capture/tools';
import { acceleratorFromKey, acceleratorLabel, terminalPath } from '../src/lib/screen-capture';

// A straight stroke from (x0, y0) by (dx, dy) over `ms`, sampled at 60 Hz, with ⌥ held alone.
function stroke(opts: { dx?: number; dy?: number; ms?: number; t0?: number; x0?: number; y0?: number; altOnly?: boolean } = {}): FlickSample[] {
  const { dx = 200, dy = -200, ms = 200, t0 = 0, x0 = 500, y0 = 600, altOnly = true } = opts;
  const n = Math.max(2, Math.round((ms / 1000) * 60));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: x0 + (dx * i) / n, y: y0 + (dy * i) / n, t: t0 + (ms * i) / n, altOnly }));
}

// Feed the stroke, then release ⌥ right after it: did the capture fire?
function fires(points: FlickSample[], rec = createFlickRecognizer()): boolean {
  for (const p of points) rec.move(p);
  return rec.altUp((points.at(-1)?.t ?? 0) + 10);
}

describe('flick gesture', () => {
  it('fires on ⌥ release after a quick lower-left → upper-right flick', () => {
    expect(fires(stroke())).toBe(true);
  });

  it('does not fire before ⌥ is released', () => {
    const rec = createFlickRecognizer();
    for (const p of stroke()) rec.move(p);
    // Releasing ⌥ is the trigger; without it nothing happens, and a reset (a click) disarms.
    rec.reset();
    expect(rec.altUp(300)).toBe(false);
  });

  it('ignores the other three diagonals and plain sideways or upward moves', () => {
    expect(fires(stroke({ dx: -200, dy: -200 }))).toBe(false);
    expect(fires(stroke({ dx: 200, dy: 200 }))).toBe(false);
    expect(fires(stroke({ dx: -200, dy: 200 }))).toBe(false);
    expect(fires(stroke({ dx: 300, dy: -20 }))).toBe(false);
    expect(fires(stroke({ dx: 20, dy: -300 }))).toBe(false);
  });

  it('ignores a flick without ⌥ alone (another modifier or a button counts as not)', () => {
    expect(fires(stroke({ altOnly: false }))).toBe(false);
  });

  it('ignores a short twitch and a slow drift', () => {
    expect(fires(stroke({ dx: 60, dy: -60 }))).toBe(false);
    expect(fires(stroke({ ms: 1500 }))).toBe(false);
  });

  it('ignores a scribble that ends up-right', () => {
    const zig: FlickSample[] = [];
    for (let i = 0; i <= 24; i++) {
      // Up-right overall, but swinging ±150 px sideways on every step.
      zig.push({ x: 500 + i * 10 + (i % 2 ? 150 : -150), y: 600 - i * 10, t: i * 16, altOnly: true });
    }
    expect(fires(zig)).toBe(false);
  });

  it('finds the flick after a wander with ⌥ held', () => {
    const wander = stroke({ dx: -80, dy: 40, ms: 150 });
    const flick = stroke({ t0: 160, x0: 420, y0: 640 });
    expect(fires([...wander, ...flick])).toBe(true);
  });

  it('a pause breaks the stroke', () => {
    const first = stroke({ dx: 100, dy: -100, ms: 100 });
    const second = stroke({ dx: 100, dy: -100, ms: 100, t0: 400, x0: 600, y0: 500 });
    expect(fires([...first, ...second])).toBe(false);
  });

  it('cools down after a hit', () => {
    const rec = createFlickRecognizer();
    expect(fires(stroke(), rec)).toBe(true);
    expect(fires(stroke({ t0: 400 }), rec)).toBe(false);
    expect(fires(stroke({ t0: 2000 }), rec)).toBe(true);
  });
});

describe('capture tool', () => {
  const linux = (has: string[], over: Partial<CaptureEnv> = {}): CaptureEnv => ({
    platform: 'linux',
    wayland: false,
    desktop: '',
    has: (bin) => has.includes(bin),
    ...over,
  });

  it('uses screencapture on macOS', () => {
    expect(captureTool({ platform: 'darwin', wayland: false, desktop: '', has: () => false }, '/t/a.png')).toEqual({
      name: 'screencapture',
      bin: '/usr/sbin/screencapture',
      args: ['-i', '-x', '/t/a.png'],
      output: 'file',
    });
  });

  it('prefers the desktop’s own tool on Linux', () => {
    const all = ['gnome-screenshot', 'spectacle', 'flameshot', 'grim', 'slurp', 'maim'];
    expect(captureTool(linux(all, { desktop: 'KDE' }), 'f')?.name).toBe('spectacle');
    expect(captureTool(linux(all, { desktop: 'ubuntu:GNOME' }), 'f')?.name).toBe('gnome-screenshot');
  });

  it('uses grim + slurp only on Wayland and maim only on X11', () => {
    expect(captureTool(linux(['grim', 'slurp', 'maim'], { wayland: true }), 'f')?.name).toBe('grim + slurp');
    expect(captureTool(linux(['grim', 'slurp', 'maim']), 'f')?.name).toBe('maim');
    expect(captureTool(linux(['grim'], { wayland: true }), 'f')).toBeNull();
  });

  it('passes the file to grim as an argument, never inside the script', () => {
    const tool = captureTool(linux(['grim', 'slurp'], { wayland: true }), "/tmp/a'; rm -rf ~.png");
    expect(tool?.args.at(-1)).toBe("/tmp/a'; rm -rf ~.png");
    expect(tool?.args[1]).not.toContain('rm -rf');
  });

  it('has nothing on Linux without a tool, nor on other platforms', () => {
    expect(captureTool(linux([]), 'f')).toBeNull();
    expect(captureTool({ platform: 'win32', wayland: false, desktop: '', has: () => true }, 'f')).toBeNull();
  });
});

describe('shortcut recording', () => {
  const key = (code: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it('records ⌘⇧2 on a Mac and Ctrl+Shift+2 elsewhere as the same accelerator', () => {
    expect(acceleratorFromKey(key('Digit2', { metaKey: true, shiftKey: true }), true)).toBe('CommandOrControl+Shift+2');
    expect(acceleratorFromKey(key('Digit2', { ctrlKey: true, shiftKey: true }), false)).toBe('CommandOrControl+Shift+2');
  });

  it('reads the physical key, whatever ⌥ or the layout types', () => {
    expect(acceleratorFromKey(key('KeyS', { altKey: true, shiftKey: true }), true)).toBe('Alt+Shift+S');
  });

  it('waits while only modifiers are down, refuses a bare letter, allows a bare F-key', () => {
    expect(acceleratorFromKey(key('ShiftLeft', { shiftKey: true }), true)).toBeNull();
    expect(acceleratorFromKey(key('KeyA'), true)).toBeNull();
    expect(acceleratorFromKey(key('F13'), true)).toBe('F13');
  });

  it('shows an accelerator the way the platform prints it', () => {
    expect(acceleratorLabel('CommandOrControl+Shift+2', true)).toBe('⇧⌘2');
    expect(acceleratorLabel('Control+Alt+Shift+CommandOrControl+S', true)).toBe('⌃⌥⇧⌘S');
    expect(acceleratorLabel('CommandOrControl+Shift+2', false)).toBe('Ctrl+Shift+2');
  });
});

describe('terminalPath', () => {
  it('types a plain path as is, with a space after', () => {
    expect(terminalPath('/var/folders/T/kermanych-shots/shot-2026-12-03T10-00-00-000Z.png')).toBe(
      '/var/folders/T/kermanych-shots/shot-2026-12-03T10-00-00-000Z.png ',
    );
  });

  it('escapes what a shell would split or expand, as a dropped file does', () => {
    expect(terminalPath("/tmp/my shot (1)'s.png")).toBe("/tmp/my\\ shot\\ \\(1\\)\\'s.png ");
  });
});
