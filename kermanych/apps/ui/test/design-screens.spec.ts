import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  sessionEvidence: vi.fn(),
  sessionShot: vi.fn(),
  sessionTree: vi.fn(),
  sessionImage: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

import { readDesignScreens } from '../src/lib/design-screens';

const DIR = 'docs/design/2026-10-29-orders';
const REFUSED = 'the real file is outside the repository or is not an image';

beforeEach(() => {
  api.sessionEvidence.mockResolvedValue({ items: [{ shot: 'a.png', caption: 'After' }] });
  api.sessionShot.mockResolvedValue(new Blob(['marked'], { type: 'image/png' }));
  api.sessionTree.mockImplementation((_id: string, path: string) =>
    Promise.resolve(path === DIR ? [{ name: 'screens', type: 'dir' }] : ['list@390.png', 'list@1280.png', '01.png'].map((name) => ({ name, type: 'file' }))),
  );
  api.sessionImage.mockImplementation((_id: string, path: string) =>
    path.endsWith('/01.png') ? Promise.reject(new Error(REFUSED)) : Promise.resolve(new Blob([path], { type: 'image/png' })),
  );
});

describe("a design's screenshots for a card", () => {
  it('names the one the api refused and keeps the rest', async () => {
    const { files, skipped } = await readDesignScreens('s1', DIR);
    expect(files.map((f) => f.name)).toEqual(['a.png', 'list@1280.png', 'list@390.png']);
    expect(skipped).toEqual([{ name: '01.png', error: REFUSED }]);
  });
});
