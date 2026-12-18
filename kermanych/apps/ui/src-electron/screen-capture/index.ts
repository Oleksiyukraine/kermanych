// «Знімок у сесію» (docs/specs/2026-12-03-screenshot-to-session.md): from any app, a global
// shortcut or the ⌥-flick starts the platform's area selection; the image goes to the clipboard
// and to the renderer, which attaches it to the last opened session. Main owns the triggers, the
// capture and the settings both need before the page loads (`screen-capture.json` in userData,
// like window-theme.json); the renderer owns where the image lands.
import { app, clipboard, desktopCapturer, globalShortcut, ipcMain, nativeImage, shell, systemPreferences, type BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { uIOhook as Hook, UiohookKeyboardEvent, UiohookMouseEvent } from 'uiohook-napi';
import { createFlickRecognizer } from './flick';
import { captureTool, LINUX_TOOLS, type CaptureEnv } from './tools';

// Decision 4: ⌘⇧2, next to the system's ⌘⇧3/4/5; Ctrl+Shift+2 off macOS.
const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+2';
// Decision 9: native sessions read the file after the capture, so it stays a week.
const SHOTS_DIR = path.join(tmpdir(), 'kermanych-shots');
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
// flameshot prints the PNG: a 6K screen is tens of MB.
const STDOUT_MAX = 256 * 1024 * 1024;
// uiohook's key codes for the two ⌥ keys (UiohookKey.Alt / AltRight), restated so the module is
// loaded only when the gesture is on.
const ALT_KEYS = new Set([0x0038, 0x0e38]);

type Settings = { shortcut: string | null; gesture: boolean };

const PRIVACY_PANE = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
} as const;

function onPath(bin: string): boolean {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      accessSync(path.join(dir, bin), constants.X_OK);
      return true;
    } catch {
      /* not in this directory */
    }
  }
  return false;
}

export class ScreenCapture {
  private settings: Settings;
  private shortcutError = false;
  private capturing = false;
  private hook: typeof Hook | undefined;
  private hookRunning = false;
  private hookError = false;
  private readonly flick = createFlickRecognizer();
  private buttons = 0;
  // The ⌥ keys held now. The pointer is followed only while one is (docs/specs/2026-12-17-performance-16gb.md,
  // decision 10): the gesture needs ⌥ down, and every other move of the pointer would run the
  // recognizer in the main process for nothing.
  private readonly altHeld = new Set<number>();
  private readonly onMove = (e: UiohookMouseEvent): void => {
    const altOnly = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && this.buttons === 0;
    this.flick.move({ x: e.x, y: e.y, t: performance.now(), altOnly });
    // A ⌥ release the hook never reported (another app's secure input took the keyboard): ⌥ is not
    // down after all, so the pointer is let go here.
    if (!e.altKey) this.followPointer(false);
  };

  constructor(
    private readonly opts: {
      file: string;
      window: () => BrowserWindow | undefined;
      // Bring the window to the front, from another app or Space.
      show: () => void;
    },
  ) {
    this.settings = this.read();
    // Wayland has no global key grabs: the shortcut goes through the desktop's GlobalShortcuts
    // portal, which Chromium uses only with this feature on. Constructed before `ready`, when
    // switches still apply.
    if (this.wayland) app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');
  }

  private read(): Settings {
    const settings: Settings = { shortcut: DEFAULT_SHORTCUT, gesture: true };
    try {
      const raw = JSON.parse(readFileSync(this.opts.file, 'utf8')) as Partial<Settings>;
      if (raw.shortcut === null || typeof raw.shortcut === 'string') settings.shortcut = raw.shortcut;
      if (typeof raw.gesture === 'boolean') settings.gesture = raw.gesture;
    } catch {
      /* first launch or an unreadable file: the defaults */
    }
    return settings;
  }

  private get wayland(): boolean {
    return process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);
  }

  private env(): CaptureEnv {
    return { platform: process.platform, wayland: this.wayland, desktop: process.env.XDG_CURRENT_DESKTOP ?? '', has: onPath };
  }

  // After `ready`: globalShortcut and the hook need the app up.
  start(): void {
    ipcMain.handle('kermanych:capture:state', () => this.state());
    ipcMain.handle('kermanych:capture:set', async (_e, patch: unknown) => await this.set(patch));
    ipcMain.handle('kermanych:capture:request', async (_e, kind: unknown) => await this.request(kind));
    this.register();
    this.syncGesture();
    // Back from System Settings with Accessibility just granted: the gesture starts.
    app.on('did-become-active', () => this.syncGesture());
    void this.sweep();
  }

  stop(): void {
    globalShortcut.unregisterAll();
    if (this.hookRunning) this.hook?.stop();
    this.hookRunning = false;
    this.followPointer(false);
  }

  // Follow the pointer (the hook's `mousemove`) or let it go. Taking it up starts a fresh stroke:
  // moves before ⌥ went down would have reset the recognizer anyway.
  private followPointer(on: boolean): void {
    if (!on) this.altHeld.clear();
    const hook = this.hook;
    if (!hook || on === hook.listeners('mousemove').includes(this.onMove)) return;
    if (on) {
      this.flick.reset();
      hook.on('mousemove', this.onMove);
    } else hook.off('mousemove', this.onMove);
  }

  private register(): void {
    globalShortcut.unregisterAll();
    this.shortcutError = false;
    const accel = this.settings.shortcut;
    if (!accel) return;
    try {
      // false: another app holds it.
      this.shortcutError = !globalShortcut.register(accel, () => void this.capture());
    } catch {
      // Not an accelerator Electron understands.
      this.shortcutError = true;
    }
  }

  private gestureBlock(): KermanychCaptureState['gestureBlock'] {
    if (process.platform === 'darwin') return systemPreferences.isTrustedAccessibilityClient(false) ? null : 'accessibility';
    if (process.platform !== 'linux') return 'unsupported';
    return this.wayland ? 'wayland' : null;
  }

  // Start or stop the input hook to match the setting. Never started without Accessibility on
  // macOS: libuiohook would show the system prompt itself (decision 6).
  private syncGesture(): void {
    const want = this.settings.gesture && this.gestureBlock() === null;
    if (want === this.hookRunning) return;
    if (!want) {
      this.hook?.stop();
      this.hookRunning = false;
      this.followPointer(false);
      this.flick.reset();
      return;
    }
    void this.startHook();
  }

  private async startHook(): Promise<void> {
    try {
      if (!this.hook) {
        // Loaded on first use, not at start: the native hook is needed only with the gesture on,
        // and a binding that fails to load (a Linux without the X11 libraries) must cost the
        // gesture alone, not the app's start.
        const { uIOhook } = await import('uiohook-napi');
        uIOhook.on('mousedown', () => {
          this.buttons += 1;
          this.flick.reset();
        });
        uIOhook.on('mouseup', () => {
          this.buttons = Math.max(0, this.buttons - 1);
        });
        uIOhook.on('keydown', (e: UiohookKeyboardEvent) => {
          if (!ALT_KEYS.has(e.keycode)) return this.flick.reset();
          this.altHeld.add(e.keycode);
          this.followPointer(true);
        });
        uIOhook.on('keyup', (e: UiohookKeyboardEvent) => {
          if (!ALT_KEYS.has(e.keycode)) return;
          this.altHeld.delete(e.keycode);
          if (!this.altHeld.size) this.followPointer(false);
          if (this.flick.altUp(performance.now())) void this.capture();
        });
        this.hook = uIOhook;
      }
      // The setting may have flipped while the module loaded.
      if (this.hookRunning || !this.settings.gesture || this.gestureBlock() !== null) return;
      this.hook.start();
      this.hookRunning = true;
      this.hookError = false;
    } catch (err) {
      this.hookError = true;
      console.error('[screen-capture] input hook failed to start', err);
    }
  }

  state(): KermanychCaptureState {
    const mac = process.platform === 'darwin';
    const block = this.settings.gesture ? (this.gestureBlock() ?? (this.hookError ? 'hook' : null)) : null;
    return {
      platform: mac ? 'mac' : process.platform === 'linux' ? 'linux' : 'other',
      shortcut: this.settings.shortcut,
      shortcutError: this.shortcutError,
      gesture: this.settings.gesture,
      gestureBlock: block,
      accessibility: mac ? (systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'missing') : null,
      screen: mac ? systemPreferences.getMediaAccessStatus('screen') : null,
      tool: captureTool(this.env(), '')?.name ?? null,
      tools: mac ? [] : [...LINUX_TOOLS],
    };
  }

  private async set(patch: unknown): Promise<KermanychCaptureState> {
    const p = (patch ?? {}) as Partial<Settings>;
    if (p.shortcut === null || (typeof p.shortcut === 'string' && p.shortcut.trim())) {
      this.settings.shortcut = p.shortcut;
      this.register();
    }
    if (typeof p.gesture === 'boolean') {
      this.settings.gesture = p.gesture;
      this.syncGesture();
    }
    await writeFile(this.opts.file, JSON.stringify(this.settings));
    return this.state();
  }

  // «Дозволити» in Settings (decision 6): the system's own prompt where macOS has one, then the
  // Privacy pane, which is the only place a refused permission comes back.
  private async request(kind: unknown): Promise<KermanychCaptureState> {
    if (process.platform !== 'darwin') return this.state();
    if (kind === 'accessibility') {
      if (!systemPreferences.isTrustedAccessibilityClient(true)) await shell.openExternal(PRIVACY_PANE.accessibility);
    } else if (kind === 'screen') {
      // Asking for a screen source registers the app with TCC and shows the prompt the first time.
      if (systemPreferences.getMediaAccessStatus('screen') === 'not-determined') {
        await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
      }
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') await shell.openExternal(PRIVACY_PANE.screen);
    }
    this.syncGesture();
    return this.state();
  }

  // One selection at a time: a second trigger while the crosshair is up is ignored.
  async capture(): Promise<void> {
    if (this.capturing) return;
    this.capturing = true;
    try {
      await mkdir(SHOTS_DIR, { recursive: true });
      const file = path.join(SHOTS_DIR, `shot-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
      const tool = captureTool(this.env(), file);
      if (!tool) {
        this.opts.show();
        this.send({ ok: false, reason: 'no-tool', tools: [...LINUX_TOOLS] });
        return;
      }
      const run = Promise.withResolvers<Buffer | null>();
      execFile(tool.bin, tool.args, { encoding: 'buffer', maxBuffer: STDOUT_MAX }, (err, out) => run.resolve(err ? null : out));
      const stdout = await run.promise;
      if (tool.output === 'stdout') {
        if (!stdout?.length) return;
        await writeFile(file, stdout);
      }
      // Esc: the tool exits without writing the file.
      const bytes = await readFile(file).catch(() => null);
      if (!bytes?.length) return;
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return;
      clipboard.writeImage(image);
      this.opts.show();
      this.send({ ok: true, path: file, bytes: new Uint8Array(bytes) });
    } finally {
      this.capturing = false;
    }
  }

  private send(shot: KermanychCaptureShot): void {
    this.opts.window()?.webContents.send('kermanych:capture:shot', shot);
  }

  // Decision 9: shots older than a week go at start.
  private async sweep(): Promise<void> {
    const names = await readdir(SHOTS_DIR).catch(() => [] as string[]);
    const now = Date.now();
    for (const name of names) {
      const file = path.join(SHOTS_DIR, name);
      const info = await stat(file).catch(() => null);
      if (info && now - info.mtimeMs > KEEP_MS) await rm(file, { force: true }).catch(() => {});
    }
  }
}
