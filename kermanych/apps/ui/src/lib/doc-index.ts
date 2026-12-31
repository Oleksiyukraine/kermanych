import { DOC_SEARCH_RECENT_DAYS, type DocIndexFailure, type DocIndexStatus, type DocPullRule } from '@kermanych/core';

type Tr = (key: string, named?: Record<string, unknown>) => string;

const PULL_RULE: Record<DocPullRule, string> = {
  searched: 'docsPage.pullSearched',
  slack: 'docsPage.pullSlack',
  unknown: 'docsPage.pullUnknown',
  unused: 'docsPage.pullUnused',
};

// The index block of «Документація», line by line: the size, the lag behind the checkout, the
// searches, and whether the index refreshes by itself here, with the reason.
export function docIndexLines(s: DocIndexStatus, t: Tr): string[] {
  const lines: string[] = [];
  const day = (iso: string | null) => (iso ?? '').slice(0, 10);
  const { hold } = s;

  lines.push(s.fileCount ? t('docsPage.indexSummary', { files: s.fileCount, when: day(s.lastIndexedAt) }) : t('docsPage.indexNever'));

  if (s.updating) lines.push(t('docsPage.indexUpdating'));
  else if (s.fileCount && !s.behind) lines.push(t('docsPage.indexCurrent'));
  // Another branch, or an older checkout: the index differs, and may well be the newer of the two.
  else if (s.fileCount) lines.push(t(hold ? 'docsPage.indexDiffers' : 'docsPage.indexBehind', { n: s.behind }));

  if (!s.usage) lines.push(t('docsPage.searchesUnknown'));
  else if (!s.usage.count) lines.push(t('docsPage.searchesNone'));
  else lines.push(t('docsPage.searches', { n: s.usage.count, when: day(s.usage.lastSearchedAt) }));

  if (hold?.kind === 'branch') {
    lines.push(t('docsPage.holdBranch', { branch: hold.branch || t('docsPage.holdDetached'), base: hold.base }));
    return lines;
  }
  lines.push(t(PULL_RULE[s.afterPull], { days: DOC_SEARCH_RECENT_DAYS }));
  if (hold) lines.push(t('docsPage.holdBehind', { base: hold.base, n: hold.commits }));
  return lines;
}

// Which documentation files were not indexed and why, in one line: the first `max` by name, the
// rest as a count. The reason is the first file's: one cause usually fails them all.
export function docIndexFailureText(failed: DocIndexFailure[], t: Tr, max: number): string {
  const names = failed.slice(0, max).map((f) => `${f.folder}/${f.path}`);
  if (failed.length > max) names.push(t('docsPage.indexFailedMore', { n: failed.length - max }));
  return t('docsPage.indexFailed', { n: failed.length, files: names.join(', '), error: failed[0]?.error ?? '' });
}
