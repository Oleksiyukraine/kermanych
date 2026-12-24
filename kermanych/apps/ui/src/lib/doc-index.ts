import type { DocIndexFailure } from '@kermanych/core';

type Tr = (key: string, named?: Record<string, unknown>) => string;

// Which documentation files were not indexed and why, in one line: the first `max` by name, the
// rest as a count. The reason is the first file's: one cause usually fails them all.
export function docIndexFailureText(failed: DocIndexFailure[], t: Tr, max: number): string {
  const names = failed.slice(0, max).map((f) => `${f.folder}/${f.path}`);
  if (failed.length > max) names.push(t('docsPage.indexFailedMore', { n: failed.length - max }));
  return t('docsPage.indexFailed', { n: failed.length, files: names.join(', '), error: failed[0]?.error ?? '' });
}
