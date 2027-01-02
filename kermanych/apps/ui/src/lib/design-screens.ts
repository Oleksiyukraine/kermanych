import { DESIGN_SCREENS_DIR, designScreenshots, shotMimeType } from '@kermanych/core';
import { api } from './api';
import type { LoadedImages } from './task-editor';

// A design's screenshots, for «Задача →» on its README (the card's images): the screenshots the
// design session marked as evidence, in marking order (docs/specs/2026-12-18-agent-screenshots.md,
// decision 7), then the PNGs an older design folder keeps in `screens/` (docs/specs/2026-10-29-design-tab.md),
// widest first (core designScreenshots). The folder must exist (callers read its README first);
// `screens/` may not — a design that keeps none is «none», not a failure, so the folder is listed
// first. A marked shot whose file is gone is left out; a saved PNG that cannot be read, or that the
// api refuses because it is a symlink to something else, is named in `skipped`
// (docs/specs/2027-01-02-design-screens-symlink-escape.md).
export async function readDesignScreens(sessionId: string, designDir: string): Promise<LoadedImages> {
  const [marked, saved] = await Promise.all([markedScreens(sessionId), savedScreens(sessionId, designDir)]);
  return { files: [...marked, ...saved.files], skipped: saved.skipped };
}

async function markedScreens(sessionId: string): Promise<File[]> {
  const { items } = await api.sessionEvidence(sessionId);
  const blobs = await Promise.allSettled(items.map((i) => api.sessionShot(sessionId, i.shot)));
  return items.flatMap((i, n) => {
    const got = blobs[n];
    if (got?.status !== 'fulfilled') return [];
    return [new File([got.value], i.shot, { type: got.value.type || shotMimeType(i.shot) })];
  });
}

async function savedScreens(sessionId: string, designDir: string): Promise<Required<LoadedImages>> {
  const dir = `${designDir}/${DESIGN_SCREENS_DIR}`;
  const parent = await api.sessionTree(sessionId, designDir);
  const entries = parent.some((e) => e.type === 'dir' && e.name === DESIGN_SCREENS_DIR) ? await api.sessionTree(sessionId, dir) : [];
  const paths = designScreenshots(
    designDir,
    entries.filter((e) => e.type === 'file').map((e) => `${dir}/${e.name}`),
  );
  const blobs = await Promise.allSettled(paths.map((p) => api.sessionImage(sessionId, p)));
  const out: Required<LoadedImages> = { files: [], skipped: [] };
  blobs.forEach((got, i) => {
    const name = paths[i]!.split('/').pop()!;
    if (got.status === 'fulfilled') out.files.push(new File([got.value], name, { type: 'image/png' }));
    else out.skipped.push({ name, error: got.reason instanceof Error ? got.reason.message : String(got.reason) });
  });
  return out;
}
