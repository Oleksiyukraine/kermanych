// apps/ui/src/lib/cuk-places.ts
// The places ЦУК's `navigate` may go to (docs/specs/2026-11-04-cuk-control-console.md): the tabs,
// the Менеджмент sections the operator may open, every settings section, and the screens that finish a
// project's setup or show an unused feature (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md,
// decision 11) — two of them panels of the window ЦУК itself is in. The prompt is
// shown `id — label`; the executor resolves the id against this same list, so the model cannot
// route anywhere else.
import type { RouteLocationRaw } from 'vue-router';
import {
  MANAGEMENT_DEFAULT_SECTION,
  MANAGEMENT_SECTIONS,
  MINION_AGENT_ID,
  TESTER_AGENT_ID,
  type CukPlace,
  type FeatureTipCode,
  type SetupItemKey,
} from '@kermanych/core';
import { AI_TEAM_SECTIONS } from './ai-team';
import { SETTINGS_CATEGORIES, type SettingsDialogScope } from './settings';
import { testingSettingsRoute } from './tester';

/**
 * `inside`: a part of the central terminal's own window. `settings`: a section of the modal with a
 * project's or a workspace's settings (stores/settings-dialog.ts); whose, the opener says. Any other
 * place is a screen. `everyProject`: the screen is about the whole machine, so the header's selection
 * is cleared for it. Opened by lib/open-place.ts.
 */
export type Place = CukPlace &
  (
    | { to: RouteLocationRaw; everyProject?: true }
    | { inside: 'schedule' | 'research' }
    | { settings: { scope: SettingsDialogScope; section: string } }
  );

type T = (key: string) => string;

/** `projectId`: the project selected at the top; the per-project screens open on it. */
export function cukPlaces(t: T, { manager, projectId }: { manager: boolean; projectId?: string | undefined }): Place[] {
  const tabs: Place[] = [
    { id: 'agents', label: t('common.nav.viewAgents'), to: { name: 'agents' } },
    { id: 'board', label: t('common.nav.viewBoard'), to: { name: 'board' } },
    { id: 'synergy', label: t('common.nav.viewSynergy'), to: { name: 'synergy' } },
    { id: 'testing', label: t('common.nav.viewTesting'), to: { name: 'testing' } },
    { id: 'ai-team', label: t('common.nav.viewAiTeam'), to: { name: 'ai-team' } },
    { id: 'management', label: t('common.nav.viewManagement'), to: { name: MANAGEMENT_DEFAULT_SECTION } },
    { id: 'analytics', label: t('common.nav.viewAnalytics'), to: { name: 'analytics' } },
  ];
  const terminal: Place[] = [
    { id: 'terminal:schedule', label: `${t('cuk.terminal.name')} › ${t('cuk.notifications.tabs.schedule')}`, inside: 'schedule' },
    { id: 'terminal:research', label: `${t('cuk.terminal.name')} › ${t('cuk.terminal.tabs.research')}`, inside: 'research' },
  ];
  // The tip counts the findings of every project here, and the inbox lists the selected scope's only.
  const findings: Place = {
    id: 'board:findings',
    label: `${t('common.nav.viewBoard')} › ${t('cuk.places.allFindings')}`,
    to: { name: 'board', query: { view: 'findings' } },
    everyProject: true,
  };
  const testing: Place[] = projectId
    ? [{ id: 'testing:settings', label: `${t('common.nav.viewTesting')} › ${t('testing.settings.title')}`, to: testingSettingsRoute(projectId) }]
    : [];
  // The page keeps its owner scope as local state, so a link names it; with no project selected
  // there is none to name. Хелпери belong to no owner.
  const scope = projectId ? { query: { scope: 'project' } } : {};
  const aiTeam: Place[] = AI_TEAM_SECTIONS.map((s) => ({
    id: `ai-team:${s.key}`,
    label: `${t('common.nav.viewAiTeam')} › ${t(`aiTeam.sections.${s.key}.label`)}`,
    to: { name: 'ai-team', params: { section: s.key }, ...(s.key === 'helpers' ? {} : scope) },
  }));
  const agents: Place[] = [MINION_AGENT_ID, TESTER_AGENT_ID].map((id) => ({
    id: `ai-team:${id}`,
    label: `${t('common.nav.viewAiTeam')} › ${t('aiTeam.sections.agents.label')} › ${t(`agents.role.${id}`)}`,
    to: { name: 'ai-team', params: { section: 'agents', item: id }, ...scope },
  }));
  const sections: Place[] = MANAGEMENT_SECTIONS.filter((s) => !s.managersOnly || manager).map((s) => ({
    id: s.name,
    label: `${t('common.nav.viewManagement')} › ${s.label}`,
    to: { name: s.name },
  }));
  const settings: Place[] = SETTINGS_CATEGORIES.map((c) => ({
    id: `settings:${c.key}`,
    label: `${t('cuk.places.settings')} › ${t(`settings.scope.${c.scope}`)} › ${t(`settings.categories.${c.key}.label`)}`,
    ...(c.scope === 'app'
      ? { to: { name: 'settings', params: { section: c.key } } }
      : { settings: { scope: c.scope, section: c.key } }),
  }));
  return [...tabs, findings, ...terminal, ...testing, ...aiTeam, ...agents, ...sections, ...settings];
}

/**
 * The place that finishes each setup item, for the setup list's button and ЦУК's `navigate`
 * alike. The folder has none: the project wizard connects it.
 */
const SETUP_ITEM_PLACE: Readonly<Record<SetupItemKey, string | undefined>> = {
  folder: undefined,
  git: 'settings:project-git',
  worktree: 'settings:project-files',
  preview: 'agents',
  mcp: 'ai-team:mcp',
  testAccounts: 'testing:settings',
  docsPolicy: 'settings:project-basics',
  minion: 'ai-team:minion',
  tracker: 'management-integrations',
  slack: 'management-integrations',
  projectSkills: 'ai-team:skills',
  remote: 'settings:app-remote',
};

export const setupItemPlace = (key: SetupItemKey): string | undefined => SETUP_ITEM_PLACE[key];

/**
 * The place a feature tip's button opens. A feature with no screen of its own lives in a session or
 * in «Нова задача»: its tip opens «Агенти», and its text says where the control is.
 */
const FEATURE_TIP_PLACE: Readonly<Record<FeatureTipCode, string>> = {
  'worktree-setup': 'settings:project-files',
  minion: 'ai-team:minion',
  tester: 'ai-team:tester',
  'live-preview': 'agents',
  'deep-analysis': 'agents',
  remote: 'settings:app-remote',
  dictation: 'settings:app-voice',
  findings: 'board:findings',
  schedule: 'terminal:schedule',
  synergy: 'synergy',
  testing: 'testing',
  research: 'terminal:research',
  investigation: 'agents',
  marketer: 'agents',
  'screen-capture': 'agents',
  terminal: 'agents',
  'session-browser': 'agents',
  native: 'agents',
  'skill-import': 'ai-team:skills',
};

export const featureTipPlace = (code: FeatureTipCode): string => FEATURE_TIP_PLACE[code];

/** The place's own name, without the path that leads to it: what a button to it says. */
export const placeName = (place: Place): string => place.label.split(' › ').at(-1)!;
