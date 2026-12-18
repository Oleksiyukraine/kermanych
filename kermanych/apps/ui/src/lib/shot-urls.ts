// apps/ui/src/lib/shot-urls.ts
// «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md, decision 9): a screenshot a tool
// row names is fetched once as a Blob (the api takes only a bearer header) and shown through an
// object URL, kept per session and shot name. The oldest go first past CAP, their URLs revoked:
// a thumbnail already painted keeps its pixels, and a row that mounts again fetches anew.
import { api } from './api';

const CAP = 200;
const cache = new Map<string, Promise<string>>();

export function shotUrl(sessionId: string, name: string): Promise<string> {
  const key = `${sessionId}/${name}`;
  const hit = cache.get(key);
  if (hit) {
    // Most recently used goes last, so eviction takes the longest unused.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const url = api.sessionShot(sessionId, name).then((blob) => URL.createObjectURL(blob));
  cache.set(key, url);
  // A failure is not cached: the next mount asks again.
  url.catch(() => {
    if (cache.get(key) === url) cache.delete(key);
  });
  // Insertion order is use order: the first entries are the longest unused.
  for (const [oldest, old] of cache) {
    if (cache.size <= CAP) break;
    cache.delete(oldest);
    old.then(URL.revokeObjectURL, () => undefined);
  }
  return url;
}
