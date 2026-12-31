import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { CukChatAsk, ManagementChatAsk } from '@kermanych/core';

// The browser's half of docs/specs/2026-12-31-chat-history-after-restart.md: the last turns of the
// transcript travel with every message, and a reply from a new child marks the place once.
const cukChat = vi.fn();
const managementChat = vi.fn();
const LINE = 'management.assistant.restarted';

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));
vi.mock('../src/lib/telemetry', () => ({ trackFeature: () => undefined, trackModalScreen: () => () => undefined }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: true }));
vi.mock('../src/lib/api', () => ({
  api: {
    adviceSetups: () => Promise.resolve({ setups: [] }),
    cukChat: (ask: unknown) => cukChat(ask),
    resetCukChat: () => Promise.resolve({ ok: true }),
    managementChat: (ask: unknown) => managementChat(ask),
    resetManagementChat: () => Promise.resolve({ ok: true }),
  },
}));
vi.mock('../src/stores/orchestrator', () => ({
  useOrchestrator: () => ({ selectedWorkspaceId: 'w1', selectedProjectId: undefined, projects: [], sessions: [], previews: {}, notify: vi.fn() }),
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
vi.mock('../src/stores/home-todo', () => ({ useHomeTodo: () => ({ listFor: () => [] }) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u' } }) }));
vi.mock('../src/stores/assistant-overlay', () => ({ useAssistantOverlay: () => ({ close: vi.fn() }) }));
vi.mock('../src/stores/advice', () => ({ useAdvice: () => ({ list: [] }) }));
vi.mock('../src/stores/schedules', () => ({ useSchedules: () => ({ tasks: [] }) }));
const tracker = { integration: null, integrations: [], activeId: null, tokenPresent: false, issues: [] };
vi.mock('../src/stores/jira', () => ({ useJira: () => tracker }));
vi.mock('../src/stores/plane', () => ({ usePlane: () => tracker }));
vi.mock('../src/stores/risks', () => ({ useRisks: () => ({ byWorkspace: { w1: [] } }) }));
vi.mock('../src/stores/release-notes', () => ({ useReleaseNotes: () => ({ byWorkspace: { w1: [] }, load: vi.fn() }) }));
vi.mock('../src/stores/project-docs', () => ({ useProjectDocs: () => ({ activeProjectId: undefined }) }));

import { useCukChat } from '../src/stores/cuk-chat';
import { useManagementChat } from '../src/stores/management-chat';

const reply = (text: string, over: object = {}) => ({ text, actions: [], rejected: [], notices: [], trackerChanges: [], ms: 1, ...over });
const words = (entries: readonly object[]) => entries.map((e) => ('text' in e ? e.text : undefined));

beforeEach(() => {
  setActivePinia(createPinia());
  cukChat.mockReset();
  managementChat.mockReset();
});

// What each chat answers with and how it is asked; the behaviour is one.
const chats = [
  { name: 'ЦУК', mock: cukChat, make: () => { const c = useCukChat(); return { c, send: (t: string) => c.send(t) }; } },
  { name: 'Менеджмент', mock: managementChat, make: () => { const c = useManagementChat(); return { c, send: (t: string) => c.send(t, 'management-home') }; } },
];

describe.each(chats)('$name after its assistant restarted', ({ mock, make }) => {
  const history = (call: number) => (mock.mock.calls[call]![0] as CukChatAsk | ManagementChatAsk).history;

  it('sends the turns before the message and marks the restart once, above the message it met', async () => {
    const { c, send } = make();
    mock.mockResolvedValueOnce(reply('A1', { rejected: [{ code: 'x', text: 'відмова' }] }));
    mock.mockResolvedValueOnce(reply('A2', { restarted: true }));
    mock.mockResolvedValueOnce(reply('A3'));
    await send('Q1');
    await send('Q2');
    await send('Q3');
    expect(history(0)).toBeUndefined();
    // The words of both sides; what the app wrote (the refusal, the restart line) stays out.
    expect(history(1)).toEqual([{ role: 'user', text: 'Q1' }, { role: 'assistant', text: 'A1' }]);
    expect(history(2)?.map((t) => t.text)).toEqual(['Q1', 'A1', 'Q2', 'A2']);
    const lines = words(c.entries);
    expect(lines.filter((l) => l === LINE)).toHaveLength(1);
    expect(lines.slice(lines.indexOf(LINE))).toEqual([LINE, 'Q2', 'A2', 'Q3', 'A3']);
    expect(c.entries.find((e) => e.kind === 'result' && e.text === LINE)).toMatchObject({ level: 'info' });
  });

  it('sends no history after «×»', async () => {
    const { c, send } = make();
    mock.mockResolvedValue(reply('A'));
    await send('Q1');
    await c.reset();
    await send('Q2');
    expect(history(1)).toBeUndefined();
    expect(words(c.entries)).toEqual(['Q2', 'A']);
  });
});

// The api answers documentation from a second child of the same conversation.
it('Менеджмент sends each of its two assistants only the turns it took part in', async () => {
  const chat = useManagementChat();
  managementChat.mockImplementation((ask: ManagementChatAsk) => Promise.resolve(reply(`re ${ask.text}`)));
  await chat.send('ризики', 'management-risks');
  await chat.send('документація', 'management-docs');
  await chat.send('ще ризики', 'management-home');
  await chat.send('ще документація', 'management-docs');
  const sent = managementChat.mock.calls.map(([a]) => (a as ManagementChatAsk).history?.map((t) => t.text));
  expect(sent).toEqual([undefined, undefined, ['ризики', 're ризики'], ['документація', 're документація']]);
});
