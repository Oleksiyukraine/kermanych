import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { RouteLocationRaw, Router } from 'vue-router';
import type { CukAction, CukChatAsk } from '@kermanych/core';
import { useCukChat } from '../src/stores/cuk-chat';
import { useSettingsDialog } from '../src/stores/settings-dialog';
import { cukPlaces, featureTipPlace } from '../src/lib/cuk-places';
import { openPlace } from '../src/lib/open-place';

const rows = [
  { id: 'a', name: 'Alpha', workspaceId: 'w' },
  { id: 'b', name: 'Beta', workspaceId: 'w' },
];
const local = reactive({
  projects: rows,
  sessions: [],
  previews: {},
  selectedWorkspaceId: 'w' as string | undefined,
  selectedProjectId: 'a' as string | undefined,
  selectProject: (id: string) => void (local.selectedProjectId = id),
  selectSession: () => undefined,
  selectWorkspace: (id?: string) => {
    local.selectedWorkspaceId = id;
    local.selectedProjectId = undefined;
  },
});
let actions: CukAction[] = [];
let asked: CukChatAsk | undefined;
const center = { tab: 'feed', close: () => undefined };
const overlay = { panel: 'cuk', open: true, show: () => void (overlay.open = true), close: () => void (overlay.open = false) };

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k } }));
vi.mock('../src/lib/telemetry', () => ({ trackFeature: () => undefined, trackModalScreen: () => () => undefined }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: true }));
vi.mock('../src/lib/api', () => ({
  api: {
    adviceSetups: () => Promise.resolve({ setups: [] }),
    adviceSetup: () => Promise.reject(new Error('offline')),
    projectSkills: () => Promise.resolve({ view: [], repo: {} }),
    findings: () => Promise.resolve([]),
    cukChat: (ask: CukChatAsk) => Promise.resolve(void (asked = ask)).then(() => ({ text: 'ok', actions, rejected: [], notices: [] })),
  },
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => local }));
vi.mock('../src/stores/seen', () => ({ useSeen: () => ({ isUnseen: () => false }) }));
vi.mock('../src/stores/projects', () => ({
  useProjects: () => ({
    projects: rows,
    byId: new Map(rows.map((p) => [p.id, p])),
    workspaces: [{ id: 'w', name: 'Work' }],
    workspaceById: new Map([['w', { id: 'w', name: 'Work' }]]),
    members: {},
    loadMembers: () => Promise.reject(new Error('offline')),
    myRole: () => 'developer',
    canManageWorkspace: () => false,
  }),
}));
vi.mock('../src/stores/board', () => ({ useBoard: () => ({ loaded: true, tasks: [] }) }));
vi.mock('../src/stores/home-todo', () => ({ useHomeTodo: () => ({ listFor: () => [] }) }));
vi.mock('../src/stores/auth', () => ({ useAuth: () => ({ user: { id: 'u' } }) }));
vi.mock('../src/stores/assistant-overlay', () => ({ useAssistantOverlay: () => overlay }));
vi.mock('../src/stores/notification-center', () => ({ useNotificationCenter: () => center }));
vi.mock('../src/stores/advice', () => ({
  useAdvice: () => ({ list: [{ id: 't1', kind: 'feature', code: 'findings', params: { n: 12 }, at: '2026-12-26T10:00:00Z', seen: false }] }),
}));
vi.mock('../src/stores/schedules', () => ({ useSchedules: () => ({ tasks: [] }) }));
vi.mock('../src/stores/pr-loop', () => ({ usePrLoop: () => ({ states: {}, repos: {} }) }));

describe('ЦУК navigates after its own scope change', () => {
  const pushed: RouteLocationRaw[] = [];
  beforeEach(() => {
    setActivePinia(createPinia());
    pushed.length = 0;
    local.selectedWorkspaceId = 'w';
    local.selectedProjectId = 'a';
  });

  async function answer(...list: CukAction[]) {
    actions = list;
    const chat = useCukChat();
    chat.bindRouter({ currentRoute: { value: { name: 'agents' } }, push: (to: RouteLocationRaw) => Promise.resolve(void pushed.push(to)) } as unknown as Router);
    await chat.send('що доналаштувати?');
    return chat.entries.flatMap((e) => (e.kind === 'result' ? [`${e.level} ${e.text}`] : []));
  }

  // The testing settings hold logins and passwords: the old project's would take the new one's.
  it('opens the testing settings of the project it has just selected', async () => {
    await answer({ kind: 'scope.select', project: 'Beta' }, { kind: 'navigate', place: 'testing:settings' });
    expect(local.selectedProjectId).toBe('b');
    expect(pushed).toEqual([{ name: 'testing', query: { settings: 'b' } }]);
  });

  it('opens the settings modal of the project it has just selected, over the current screen', async () => {
    await answer({ kind: 'scope.select', project: 'Beta' }, { kind: 'navigate', place: 'settings:project-git' });
    expect(useSettingsDialog().target).toEqual({ scope: 'project', id: 'b', section: 'project-git' });
    expect(pushed).toEqual([]);
  });

  // The worktree tip counts one project's sessions: its button must not open the selected project's files.
  it('opens a tip’s settings for the tip’s own project and leaves the selection alone', async () => {
    const place = cukPlaces((k) => k, { manager: false, projectId: 'b' }).find((p) => p.id === featureTipPlace('worktree-setup'))!;
    overlay.open = true;
    expect(await openPlace(place, undefined, 'b')).toBe(true);
    expect(useSettingsDialog().target).toEqual({ scope: 'project', id: 'b', section: 'project-files' });
    expect([local.selectedProjectId, overlay.open]).toEqual(['a', false]);
  });

  it('asks to pick a project when a workspace is selected and a project’s settings are asked for', async () => {
    const lines = await answer({ kind: 'scope.select', workspace: 'Work' }, { kind: 'navigate', place: 'settings:project-git' });
    expect(useSettingsDialog().target).toBeUndefined();
    expect(lines).toContain('warn settings.dialog.pick.project');
  });

  it('says the place is missing when the new scope has none, instead of opening the old project’s', async () => {
    const lines = await answer({ kind: 'scope.select', workspace: 'Work' }, { kind: 'navigate', place: 'testing:settings' });
    expect(pushed).toEqual([]);
    expect(lines).toContain('warn cuk.result.placeMissing');
  });

  // docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 11.
  it('tells ЦУК the open feature tips with their places, and opens the one inside its own window there', async () => {
    await answer({ kind: 'navigate', place: 'board:findings' });
    expect(asked!.context.advice).toEqual([{ code: 'findings', text: 'cuk.advice.tips.findings.signal cuk.advice.tips.findings.text', place: 'board:findings' }]);
    expect(pushed).toEqual([{ name: 'board', query: { view: 'findings' } }]);
    // The tip counts every project's findings, so the inbox must not stay narrowed to the selected one.
    expect([local.selectedProjectId, local.selectedWorkspaceId]).toEqual([undefined, undefined]);
    expect(overlay.open).toBe(false);
    overlay.open = true;
    await answer({ kind: 'navigate', place: 'terminal:schedule' });
    expect(pushed).toHaveLength(1);
    expect([center.tab, overlay.open]).toEqual(['schedule', true]);
  });
});
