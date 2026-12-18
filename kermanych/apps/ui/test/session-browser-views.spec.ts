import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionBrowsers } from '../src-electron/session-browser/browsers';

// Electron is faked: the session browser's views are WebContentsViews whose webContents answer
// every call; only what the tests look at (visibility, throttling, close) is recorded.
const ipc = vi.hoisted(() => ({ on: new Map<string, (...args: unknown[]) => unknown>() }));

vi.mock('electron', () => {
  function webContents() {
    const known: Record<string, unknown> = {
      isDestroyed: () => false,
      getURL: () => '',
      getTitle: () => '',
      isLoading: () => false,
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      debugger: { attach() {}, sendCommand: async () => ({}), on() {}, isAttached: () => true, detach() {} },
      throttling: false,
      setBackgroundThrottling(on: boolean) {
        known.throttling = on;
      },
    };
    return new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : () => {}) });
  }
  class WebContentsView {
    webContents = webContents();
    visible = true;
    setVisible(visible: boolean) {
      this.visible = visible;
    }
    setBounds() {}
    setBackgroundColor() {}
  }
  const session = { fromPartition: () => new Proxy({ getUserAgent: () => 'Chrome' }, { get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : () => {}) }) };
  return {
    app: { getPath: () => tmpdir(), getName: () => 'Kermanych' },
    ipcMain: {
      on: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.on.set(channel, fn),
      handle: () => {},
    },
    session,
    shell: { openExternal: async () => {} },
    WebContentsView,
  };
});

type FakeView = { visible: boolean; webContents: { throttling: boolean } };

function setup() {
  const browsers = new SessionBrowsers();
  const children = new Set<FakeView>();
  browsers.attach({
    on() {},
    isDestroyed: () => false,
    getContentSize: () => [1200, 800],
    webContents: { send() {}, focus() {} },
    contentView: { addChildView: (v: FakeView) => children.add(v), removeChildView: (v: FakeView) => children.delete(v) },
  } as never);
  const show = (sessionId: string) => ipc.on.get('kermanych:browser:show')!({}, sessionId, 'p1', { x: 0, y: 0, width: 800, height: 600 });
  return { browsers, children, show };
}

describe('session browser live views', () => {
  beforeEach(() => ipc.on.clear());

  it('caps live views at the applied profile, read at every new view, and at 6 without one', () => {
    const { browsers, children, show } = setup();
    let limit: number | null = 3;
    browsers.limitLiveViews(() => limit);
    for (const id of ['a', 'b', 'c', 'd']) show(id);
    expect(children.size).toBe(3);
    // The least recently used goes first.
    expect(['a', 'b', 'c', 'd'].map((id) => browsers.has(id))).toEqual([false, true, true, true]);

    limit = null;
    for (const id of ['e', 'f', 'g', 'h']) show(id);
    expect(children.size).toBe(6);
    expect(browsers.has('b')).toBe(false);
    expect(browsers.has('c')).toBe(true);
  });

  it('hides and throttles a parked view nobody uses, and wakes it when shown again', () => {
    const { children, show } = setup();
    show('a');
    show('b');
    const [a, b] = [...children];
    expect(a).toMatchObject({ visible: false, webContents: { throttling: true } });
    expect(b).toMatchObject({ visible: true, webContents: { throttling: false } });
    show('a');
    expect(a).toMatchObject({ visible: true, webContents: { throttling: false } });
    expect(b).toMatchObject({ visible: false, webContents: { throttling: true } });
  });
});
