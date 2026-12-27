import { describe, expect, it } from 'vitest';
import { FEATURE_TIPS, SETUP_ITEMS } from '@kermanych/core';
import { cukPlaces, featureTipPlace, setupItemPlace } from '../src/lib/cuk-places';

const t = (key: string) => key;

describe('the places ЦУК navigates to', () => {
  // docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decisions 5 and 11: the setup list's button and
  // ЦУК's `navigate` lead to the same screen; only the folder has none (the project wizard).
  it('has a screen for every setup item of a selected project, for a developer too', () => {
    const ids = new Set(cukPlaces(t, { manager: false, projectId: 'p1' }).map((p) => p.id));
    const homeless = SETUP_ITEMS.filter(({ key }) => !ids.has(setupItemPlace(key) ?? '')).map((i) => i.key);
    expect(homeless).toEqual(['folder']);
  });

  // The api raises a tip whatever is selected, so its button cannot depend on a project.
  it('has a place for every feature tip, with no project selected too', () => {
    const ids = new Set(cukPlaces(t, { manager: false }).map((p) => p.id));
    expect(FEATURE_TIPS.filter(({ code }) => !ids.has(featureTipPlace(code))).map((x) => x.code)).toEqual([]);
  });

  it('opens the per-project screens on the project, and offers no testing settings without one', () => {
    const to = (projectId?: string) => new Map(cukPlaces(t, { manager: true, projectId }).map((p) => [p.id, 'to' in p ? p.to : undefined]));
    const own = to('p1');
    expect(own.get('testing:settings')).toEqual({ name: 'testing', query: { settings: 'p1' } });
    expect(own.get('ai-team:mcp')).toEqual({ name: 'ai-team', params: { section: 'mcp' }, query: { scope: 'project' } });
    expect(own.get('ai-team:minion')).toMatchObject({ params: { section: 'agents', item: 'minion' }, query: { scope: 'project' } });
    const none = to();
    expect(none.has('testing:settings')).toBe(false);
    expect(none.get('ai-team:mcp')).toEqual({ name: 'ai-team', params: { section: 'mcp' } });
  });

  // docs/specs/2026-12-27-settings-scopes-modal.md: a project's and a workspace's settings have no address.
  it('routes to the app settings only; a project’s and a workspace’s open in the modal', () => {
    const places = cukPlaces(t, { manager: true, projectId: 'p1' }).filter((p) => p.id.startsWith('settings:'));
    expect(places.filter((p) => 'to' in p).every((p) => p.id.startsWith('settings:app-'))).toBe(true);
    expect(places.find((p) => p.id === 'settings:project-git')).toMatchObject({ settings: { scope: 'project', section: 'project-git' } });
    expect(places.find((p) => p.id === 'settings:workspace-members')).toMatchObject({ settings: { scope: 'workspace', section: 'workspace-members' } });
  });

  it('names every place once', () => {
    const ids = cukPlaces(t, { manager: true, projectId: 'p1' }).map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
