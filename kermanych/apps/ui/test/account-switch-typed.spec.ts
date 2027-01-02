// @vitest-environment happy-dom
// docs/specs/2027-01-02-isolate-account-data-on-switch.md: what one account typed is neither seen nor
// used by the next one in the same window, and is back when the first signs in again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia';
import { ref } from 'vue';
import type { CukChatAsk, ManagementChatAsk } from '@kermanych/core';
import type { TrayPick } from '../src/lib/browser-picks';

const cukChat = vi.fn();
const managementChat = vi.fn();
const sendFeedback = vi.fn();
const notify = vi.fn();

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));
vi.mock('../src/lib/telemetry', () => ({ track: () => undefined, trackFeature: () => undefined, trackModalScreen: () => () => undefined }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: true }));
vi.mock('@kermanych/cloud', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendFeedback: () => sendFeedback(),
}));
vi.mock('../src/lib/api', () => ({
  api: {
    adviceSetups: () => Promise.resolve({ setups: [] }),
    cukChat: (ask: unknown) => cukChat(ask),
    managementChat: (ask: unknown) => managementChat(ask),
  },
}));
vi.mock('../src/stores/orchestrator', () => ({
  useOrchestrator: () => ({
    selectedWorkspaceId: 'w1',
    projects: [],
    sessions: [],
    previews: {},
    notify,
    provideSynergyContext: () => undefined,
  }),
}));
vi.mock('../src/stores/projects', () => ({
  useProjects: () => ({
    projects: [],
    byId: new Map(),
    workspaces: [{ id: 'w1', name: 'Acme' }],
    members: { w1: [] },
    workspaceById: new Map([['w1', { id: 'w1', name: 'Acme' }]]),
    myRole: () => 'owner',
    canManageWorkspace: () => true,
  }),
}));
vi.mock('../src/stores/board', () => ({ useBoard: () => ({ loaded: true, tasks: [] }) }));
vi.mock('../src/stores/auth', async () => {
  const { reactive } = await import('vue');
  const auth = reactive({ user: null, client: {} });
  return { useAuth: () => auth };
});
vi.mock('../src/stores/app-update', () => ({ APP_VERSION: '1' }));
vi.mock('../src/stores/advice', () => ({ useAdvice: () => ({ list: [] }) }));
vi.mock('../src/stores/schedules', () => ({ useSchedules: () => ({ tasks: [] }) }));
vi.mock('../src/stores/pr-loop', () => ({ usePrLoop: () => ({ states: {}, repos: {} }) }));
const tracker = { integration: null, integrations: [], activeId: null, tokenPresent: false, issues: [] };
vi.mock('../src/stores/jira', () => ({ useJira: () => tracker }));
vi.mock('../src/stores/plane', () => ({ usePlane: () => tracker }));
vi.mock('../src/stores/risks', () => ({ useRisks: () => ({ byWorkspace: { w1: [] } }) }));
vi.mock('../src/stores/release-notes', () => ({ useReleaseNotes: () => ({ byWorkspace: { w1: [] }, load: vi.fn() }) }));
vi.mock('../src/stores/project-docs', () => ({ useProjectDocs: () => ({ activeProjectId: undefined }) }));

import { claimUnownedEntries } from '../src/lib/account-storage';
import { readCapacityPrefs } from '../src/lib/capacity-prefs';
import { readTodo } from '../src/lib/home-todo';
import { useAuth } from '../src/stores/auth';
import { useSessionBrowser } from '../src/stores/browser';
import { useCukChat } from '../src/stores/cuk-chat';
import { hasDraft, useDraft } from '../src/stores/drafts';
import { useFeedback } from '../src/stores/feedback';
import { useHomeTodo } from '../src/stores/home-todo';
import { useManagementChat } from '../src/stores/management-chat';
import { useOnboarding } from '../src/stores/onboarding';
import { promptHistory, rememberPrompt } from '../src/stores/prompt-history';
import { useTaskEditor } from '../src/stores/task-editor';

const auth = useAuth() as unknown as { user: { id: string } | null };
// As stores/auth.ts does it: the entries are handed over just before the user is set.
function signIn(id: string): void {
  if (auth.user?.id !== id) claimUnownedEntries(id);
  auth.user = { id };
}
const signOut = () => void (auth.user = null);
const todo = (ws = 'w1') => useHomeTodo().listFor(ws).map((i) => i.html);
const reply = { text: 'ok', actions: [], rejected: [], notices: [], trackerChanges: [], ms: 1 };

// The stores of a finished case would go on following `auth.user`.
afterEach(() => disposePinia(getActivePinia()!));
beforeEach(() => {
  auth.user = null;
  localStorage.clear();
  sessionStorage.clear();
  setActivePinia(createPinia());
  cukChat.mockReset().mockResolvedValue(reply);
  managementChat.mockReset().mockResolvedValue(reply);
  sendFeedback.mockReset();
  notify.mockReset();
});

describe('the composers’ drafts', () => {
  it('leave the field with their account and come back with it', () => {
    signIn('a');
    const text = ref('');
    useDraft({ text }).bind('assistant:cuk', { text: '' });
    text.value = 'чернетка A';

    signOut();
    expect(text.value).toBe('');
    signIn('b');
    expect([text.value, hasDraft('assistant:cuk')]).toEqual(['', false]);
    text.value = 'чернетка B';

    signOut();
    signIn('a');
    expect(text.value).toBe('чернетка A');
    signOut();
    signIn('b');
    expect(text.value).toBe('чернетка B');
  });

  // The write is debounced: the last words of A must not be filed under B, nor lost.
  it('are saved under the account that typed them when it leaves at once', () => {
    signIn('a');
    const text = ref('');
    useDraft({ text }).bind('assistant:cuk', { text: '' });
    text.value = 'останні слова';
    signIn('b');
    expect(JSON.parse(localStorage.getItem('kermanych.drafts.a')!)['assistant:cuk'].fields).toEqual({ text: 'останні слова' });
    window.dispatchEvent(new Event('pagehide'));
    expect(localStorage.getItem('kermanych.drafts.b')).toBeNull();
  });
});

it('the prompt history is each account’s own', () => {
  signIn('a');
  rememberPrompt('запит A');
  signOut();
  expect(promptHistory()).toEqual([]);
  signIn('b');
  expect(promptHistory()).toEqual([]);
  rememberPrompt('запит B');
  signOut();
  signIn('a');
  expect(promptHistory()).toEqual(['запит A']);
});

describe('the Action List', () => {
  it('reaches neither the next account nor its assistants', async () => {
    signIn('a');
    useHomeTodo().append('w1', [{ text: 'пункт A', kind: 'check' }]);
    signOut();
    signIn('b');
    expect(todo()).toEqual([]);
    await useCukChat().send('що в списку?');
    await useManagementChat().send('що в списку?', 'management-home');
    expect((cukChat.mock.calls[0]![0] as CukChatAsk).context.notes).toEqual([]);
    expect((managementChat.mock.calls[0]![0] as ManagementChatAsk).context.home?.todo).toEqual([]);

    signOut();
    signIn('a');
    expect(todo()).toEqual(['пункт A']);
    await useCukChat().send('а тепер?');
    expect((cukChat.mock.calls[1]![0] as CukChatAsk).context.notes?.map((n) => n.text)).toEqual(['пункт A']);
  });

  // The tile saves half a second after the last keystroke, and once more when it unmounts — by
  // then another account may be signed in.
  it('keeps an edit the tile had not saved, and its late save touches nobody’s list', () => {
    localStorage.setItem('mgmt-todo:w1.b', JSON.stringify([{ id: 'b1', kind: 'check', html: 'пункт B', done: false }]));
    signIn('a');
    const list = useHomeTodo();
    list.append('w1', [{ text: 'пункт', kind: 'check' }]);
    list.listFor('w1')[0]!.html = 'пункт, дописаний';

    signOut();
    list.persist('w1');
    expect(readTodo('w1', 'a').map((i) => i.html)).toEqual(['пункт, дописаний']);
    signIn('b');
    list.persist('w1');
    expect(todo()).toEqual(['пункт B']);
    // Nor with no sign-out between: the list on screen is read again for the new account.
    signIn('a');
    expect(list.byWorkspace.w1?.map((i) => i.html)).toEqual(['пункт, дописаний']);
    list.persist('w1');
    expect(readTodo('w1', 'b').map((i) => i.html)).toEqual(['пункт B']);
  });
});

it('the session browser’s picks and comments are each account’s own', () => {
  signIn('a');
  const browser = useSessionBrowser();
  browser.addPick('s1', { url: 'http://x' } as unknown as TrayPick['pick']);
  browser.setNote('s1', 'коментар A');
  signOut();
  signIn('b');
  expect([browser.picks, browser.notes]).toEqual([{}, {}]);
  browser.setNote('s1', 'коментар B');
  signOut();
  signIn('a');
  expect(browser.picks.s1).toHaveLength(1);
  expect(browser.notes).toEqual({ s1: 'коментар A' });
});

it('an open task form and an open project wizard close with their account', () => {
  signIn('a');
  const onboarding = useOnboarding();
  onboarding.show();
  onboarding.openWizard({ mode: 'create', workspaceId: 'w1' });
  const editor = useTaskEditor();
  editor.openTaskEditor({ origin: 'board', seed: { repos: [], text: 'текст A' } });
  signOut();
  expect([editor.open, editor.request]).toEqual([false, undefined]);
  expect([onboarding.open, onboarding.wizard]).toEqual([false, null]);
});

describe('the feedback form', () => {
  const image = { data: 'AAAA', mimeType: 'image/png', url: 'data:image/png;base64,AAAA', name: 'a.png' };

  it('opens blank for the next account', () => {
    signIn('a');
    const fb = useFeedback();
    fb.show();
    fb.kind = 'idea';
    fb.message = 'відгук A';
    fb.images = [image];
    signOut();
    signIn('b');
    expect([fb.open, fb.kind, fb.message, fb.images]).toEqual([false, 'bug', '', []]);
    signOut();
    signIn('a');
    expect(fb.message).toBe('відгук A');
  });

  it('keeps the next account’s text when the previous one’s report lands', async () => {
    signIn('a');
    const fb = useFeedback();
    fb.message = 'відгук A';
    const sent = Promise.withResolvers<void>();
    sendFeedback.mockReturnValue(sent.promise);
    const send = fb.send();
    signOut();
    signIn('b');
    fb.message = 'відгук B';
    sent.resolve();
    await send;
    expect(fb.message).toBe('відгук B');
    expect(notify).not.toHaveBeenCalled();
  });
});

it('a fresh token of the same user changes nothing', () => {
  signIn('a');
  const text = ref('');
  useDraft({ text }).bind('assistant:cuk', { text: '' });
  text.value = 'пишу';
  rememberPrompt('запит');
  const list = useHomeTodo().append('w1', [{ text: 'пункт', kind: 'check' }]);
  const fb = useFeedback();
  fb.show();
  const editor = useTaskEditor();
  editor.openTaskEditor({ origin: 'board', seed: { repos: [] } });

  signIn('a');
  expect(text.value).toBe('пишу');
  expect(promptHistory()).toEqual(['запит']);
  expect(useHomeTodo().listFor('w1')[0]?.id).toBe(list[0]!.id);
  expect([fb.open, editor.open]).toEqual([true, true]);
});

describe('entries written before keys carried an account', () => {
  const item = (html: string) => JSON.stringify([{ id: html, kind: 'check', html, done: false }]);

  it('go to the first account that signs in, whatever it opens, and the plain keys are gone', () => {
    localStorage.setItem('kermanych.promptHistory', '["старий запит"]');
    localStorage.setItem(
      'kermanych.drafts',
      JSON.stringify({ 'assistant:cuk': { fields: { text: 'стара чернетка' }, base: { text: '' }, at: Date.now() } }),
    );
    localStorage.setItem('mgmt-todo:w1', item('перший'));
    localStorage.setItem('mgmt-todo:w2', item('другий'));
    localStorage.setItem('capacity:w1', '{"teamHoursPerDay":6}');
    localStorage.setItem('mgmt-home:w1', '[]');
    localStorage.setItem('kermanych.theme', 'dark');
    sessionStorage.setItem('kermanych.browser.picks', JSON.stringify({ picks: {}, notes: { s1: 'коментар' } }));

    // A opens nothing at all; B reads everything.
    signIn('a');
    signOut();
    signIn('b');
    expect([promptHistory(), hasDraft('assistant:cuk'), todo('w1'), todo('w2')]).toEqual([[], false, [], []]);
    expect([useSessionBrowser().notes, readCapacityPrefs('w1', 'b')]).toEqual([{}, undefined]);

    signOut();
    signIn('a');
    expect([promptHistory(), hasDraft('assistant:cuk'), todo('w1'), todo('w2')]).toEqual([['старий запит'], true, ['перший'], ['другий']]);
    expect([useSessionBrowser().notes, readCapacityPrefs('w1', 'a')]).toEqual([{ s1: 'коментар' }, { teamHoursPerDay: 6 }]);
    for (const key of ['kermanych.promptHistory', 'kermanych.drafts', 'mgmt-todo:w1', 'mgmt-todo:w2', 'capacity:w1']) {
      expect(localStorage.getItem(key)).toBeNull();
    }
    expect(sessionStorage.getItem('kermanych.browser.picks')).toBeNull();
    // The layout stays this machine's.
    expect([localStorage.getItem('mgmt-home:w1'), localStorage.getItem('kermanych.theme')]).toEqual(['[]', 'dark']);
  });

  it('do not replace what the account already has', () => {
    localStorage.setItem('kermanych.promptHistory', '["старий"]');
    localStorage.setItem('kermanych.promptHistory.a', '["свій"]');
    signIn('a');
    expect(promptHistory()).toEqual(['свій']);
    expect(localStorage.getItem('kermanych.promptHistory')).toBeNull();
  });
});
