import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { DocIndexStatus } from '@kermanych/core';
import { useDocIndexStatus } from '../src/composables/useDocIndexStatus';
import { docIndexLines } from '../src/lib/doc-index';
import { uk } from '../src/i18n/uk';

const replies: { id: string; reply: PromiseWithResolvers<DocIndexStatus> }[] = [];
vi.mock('../src/lib/api', () => ({
  api: {
    docsIndex: (id: string) => {
      const reply = Promise.withResolvers<DocIndexStatus>();
      replies.push({ id, reply });
      return reply.promise;
    },
  },
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => ({ notify: vi.fn() }) }));

const status = (over: Partial<DocIndexStatus> = {}): DocIndexStatus => ({
  fileCount: 12,
  lastIndexedAt: '2026-12-30T10:00:00Z',
  behind: 0,
  updating: false,
  usage: { count: 3, lastSearchedAt: '2026-12-29T10:00:00Z' },
  afterPull: 'searched',
  ...over,
});

// The catalog's own words, so a missing key or a wrong name of a value shows.
const t = (key: string, named: Record<string, unknown> = {}) => {
  const text = (uk.docsPage as Record<string, string>)[key.replace('docsPage.', '')];
  if (!text) throw new Error(`no ${key}`);
  return text.replace(/\{(\w+)\}/g, (_m, name: string) => {
    if (!(name in named)) throw new Error(`${key} has no {${name}}`);
    return String(named[name]);
  });
};

describe('docIndexLines', () => {
  it('shows a current index of a project somebody searches', () => {
    expect(docIndexLines(status(), t)).toEqual([
      'Проіндексовано файлів: 12 · 2026-12-30',
      'Індекс відповідає checkout',
      'Пошуків: 3 · останній 2026-12-29',
      'Pull оновлює індекс: у документації шукали за останні 30 днів',
    ]);
  });

  it('shows the lag, no searches, and that a Pull leaves the index alone', () => {
    const lines = docIndexLines(status({ behind: 5, usage: { count: 0, lastSearchedAt: null }, afterPull: 'unused' }), t);
    expect(lines.slice(1)).toEqual([
      'Індекс відстає від checkout, файлів: 5',
      'У документації ще не шукали',
      'Pull не оновлює індекс: за останні 30 днів у документації не шукали',
    ]);
  });

  it('does not show a lag for a project without an index', () => {
    const lines = docIndexLines(status({ fileCount: 0, lastIndexedAt: null, behind: 40 }), t);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('Ще не проіндексовано');
  });

  it('explains another branch instead of promising an update after a Pull', () => {
    const lines = docIndexLines(status({ behind: 5, hold: { kind: 'branch', branch: 'feature/x', base: 'dev' } }), t);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe('Індекс відрізняється від цього checkout, файлів: 5');
    expect(lines[3]).toContain('checkout стоїть на «feature/x», а не на «dev»');
  });

  it('explains an older checkout beside the Pull line, an unread count and a running refresh', () => {
    const lines = docIndexLines(
      status({ behind: 5, updating: true, usage: null, afterPull: 'unknown', hold: { kind: 'behind', base: 'dev', commits: 2 } }),
      t,
    );
    expect(lines[1]).toBe('Індекс оновлюється…');
    expect(lines[2]).toContain('невідома');
    expect(lines[3]).toContain('Pull оновлює індекс');
    expect(lines[4]).toContain('відстає від «dev», комітів: 2');
  });
});

describe('useDocIndexStatus', () => {
  beforeEach(() => replies.splice(0));

  it('drops the reply of a project the operator left', async () => {
    const scope = ref('a');
    const s = useDocIndexStatus(scope, () => 0);
    scope.value = 'b';
    await nextTick();
    replies[1]!.reply.resolve(status({ fileCount: 2 }));
    await nextTick();
    replies[0]!.reply.resolve(status({ fileCount: 1 }));
    await nextTick();
    expect(s.loadedFor.value).toBe('b');
    expect(s.status.value?.fileCount).toBe(2);
  });

  it('keeps the block while it reads the same project again, also when that fails', async () => {
    const rev = ref(0);
    const s = useDocIndexStatus(ref('a'), () => rev.value);
    replies[0]!.reply.resolve(status());
    await nextTick();
    rev.value++;
    await nextTick();
    expect(replies).toHaveLength(2);
    expect(s.loadedFor.value).toBe('a');
    replies[1]!.reply.reject(new Error('cloud is down'));
    await vi.waitFor(() => expect(s.error.value).toContain('cloud is down'));
    expect(s.status.value?.fileCount).toBe(12);
  });

  it('asks nothing while no bound project is selected', () => {
    useDocIndexStatus(ref(''), () => 0);
    expect(replies).toHaveLength(0);
  });
});
