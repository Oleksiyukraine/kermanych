import { describe, expect, it } from 'vitest';
import { bootDataFor } from '../src-electron/boot-data';

// Who gets the per-launch key from main (docs/specs/2027-01-02-ui-key-over-ipc.md).
const data = { apiBase: 'http://127.0.0.1:4317/api', uiKey: 'secret', packaged: false };

function windowWith(mainFrame: object) {
  return { isDestroyed: () => false, webContents: { mainFrame } };
}

describe('bootDataFor', () => {
  const top = { url: 'http://localhost:5317/' };

  it("answers the main window's top frame", () => {
    expect(bootDataFor(top, windowWith(top), data)).toEqual(data);
  });

  it.each([
    // Equal in content on purpose: only the frame itself counts, not what it looks like.
    ['another frame of the same window', { ...top }, windowWith(top)],
    ['the top frame of a window that was replaced', top, windowWith({ ...top })],
    ['a frame that is already gone', null, windowWith(top)],
    ['any frame while there is no main window', top, undefined],
  ])('gives nothing to %s', (_name, sender, win) => {
    expect(bootDataFor(sender, win, data)).toBeNull();
  });

  it('gives nothing, and does not throw, once the main window is destroyed', () => {
    const destroyed = {
      isDestroyed: () => true,
      get webContents(): { mainFrame: object } {
        throw new TypeError('Object has been destroyed');
      },
    };
    expect(bootDataFor(top, destroyed, data)).toBeNull();
  });
});
