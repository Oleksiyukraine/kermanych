import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@kermanych/core';
import type * as TelemetryModule from '../src/lib/telemetry';

// Product analytics (lib/telemetry.ts): what may leave the machine, and when nothing does.
const ph = vi.hoisted(() => ({
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  setPersonProperties: vi.fn(),
  reset: vi.fn(),
  register: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
  captureException: vi.fn(),
}));
vi.mock('posthog-js/full/no-external', () => ({ default: ph }));

// A fresh module per test: the key is read once, at import, as a build would compile it in.
async function load(key: string | undefined): Promise<typeof TelemetryModule> {
  vi.resetModules();
  vi.stubEnv('VITE_POSTHOG_KEY', key ?? '');
  return await import('../src/lib/telemetry');
}

const CTX = { appVersion: '1.7.0', client: 'desktop' as const, uiLanguage: 'uk' };

beforeEach(() => {
  for (const fn of Object.values(ph)) fn.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe('telemetry gate', () => {
  it('sends nothing without a key', async () => {
    const t = await load(undefined);
    t.initTelemetry(CTX);
    t.identifyUser('u1');
    t.track('task_created');
    t.trackApiFailure('GET', '/sessions', 500);
    expect(ph.init).not.toHaveBeenCalled();
    expect(ph.capture).not.toHaveBeenCalled();
    expect(ph.identify).not.toHaveBeenCalled();
  });

  // The feature tips rest on it (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 8).
  it('counts a used feature and a sent message on this machine, whatever the switch and the key', async () => {
    for (const key of [undefined, 'phc_test']) {
      const t = await load(key);
      const counted: string[] = [];
      t.onFeatureUse((f) => counted.push(f));
      t.initTelemetry(CTX);
      t.setTelemetryEnabled(false);
      t.trackFeature('terminal');
      t.trackPrompt(undefined, { mode: 'prompt' });
      t.track('task_created');
      expect(counted).toEqual(['terminal', 'prompt_sent']);
      t.setTelemetryEnabled(true);
    }
    expect(ph.capture).not.toHaveBeenCalled();
  });

  it('starts with masked autocapture and no recording, and identifies by id only', async () => {
    const t = await load('phc_test');
    t.identifyUser('user-1', { sign_in_provider: 'github' });
    t.initTelemetry(CTX);
    const [key, config] = ph.init.mock.calls[0] as [string, Record<string, unknown>];
    expect(key).toBe('phc_test');
    expect(config).toMatchObject({
      api_host: 'https://us.i.posthog.com',
      mask_all_text: true,
      mask_all_element_attributes: true,
      disable_session_recording: true,
      capture_pageview: false,
      person_profiles: 'identified_only',
    });
    expect(ph.register).toHaveBeenCalledWith({ app_version: '1.7.0', client: 'desktop', ui_language: 'uk', build: 'dev' });
    expect(ph.identify).toHaveBeenCalledWith('user-1', { sign_in_provider: 'github' });
  });

  it('tells a release build from a dev server', async () => {
    vi.stubEnv('DEV', false);
    const t = await load('phc_test');
    t.initTelemetry(CTX);
    expect(ph.register).toHaveBeenCalledWith(expect.objectContaining({ build: 'release' }));
  });

  it('stops on «off», resumes on «on», and resets the person on sign-out', async () => {
    const t = await load('phc_test');
    t.initTelemetry(CTX);
    t.identifyUser('user-1');
    t.setTelemetryEnabled(false);
    expect(ph.opt_out_capturing).toHaveBeenCalled();
    t.track('task_created');
    expect(ph.capture).not.toHaveBeenCalled();
    t.setTelemetryEnabled(true);
    expect(ph.opt_in_capturing).toHaveBeenCalled();
    t.track('task_created', { via: 'board' });
    expect(ph.capture).toHaveBeenCalledWith('task_created', { via: 'board' });
    t.forgetUser();
    expect(ph.reset).toHaveBeenCalledTimes(1);
  });

  it('reports a repeating api failure once a minute, by path template', async () => {
    const t = await load('phc_test');
    t.initTelemetry(CTX);
    t.trackApiFailure('POST', '/sessions/3f9a0c1d-2b4e-4f60-9a1b-0c2d3e4f5a6b/preview?restart=1', 500, 'x');
    t.trackApiFailure('POST', '/sessions/aaaaaaaa-2b4e-4f60-9a1b-0c2d3e4f5a6b/preview', 500, 'x');
    expect(ph.capture).toHaveBeenCalledTimes(1);
    expect(ph.capture).toHaveBeenCalledWith('api_request_failed', {
      method: 'POST',
      path: '/sessions/:id/preview',
      status: 500,
      error_code: 'x',
    });
  });
});

describe('scrubbing', () => {
  it('turns ids, names and files in an api path into :id', async () => {
    const t = await load(undefined);
    expect(t.apiPathTemplate('/projects/p_12/files/src%2Fmain.ts?repo=x')).toBe('/projects/:id/files/:id');
    expect(t.apiPathTemplate('/mcp-servers/My.Server')).toBe('/mcp-servers/:id');
    expect(t.apiPathTemplate('/auth/session')).toBe('/auth/session');
    expect(t.apiPathTemplate('/sessions/deadbeefcafe')).toBe('/sessions/:id');
  });

  it('removes urls, emails, paths and ids from a toast text', async () => {
    const t = await load(undefined);
    expect(
      t.scrub('Clone of https://github.com/acme/app failed for jane@acme.io in /Users/jane/app on feature/login (3f9a0c1d)'),
    ).toBe('Clone of <url> failed for <email> in <path> on <path> (<id>)');
    expect(t.scrub('x'.repeat(500))).toHaveLength(200);
  });

  it('rewrites every url to the screen and strips home folders from exceptions', async () => {
    const t = await load(undefined);
    t.trackScreen('settings', 'app-general');
    const page = t.sanitizeEvent({
      uuid: '1',
      event: 'feature_used',
      properties: { $current_url: 'file:///Users/jane/Kermanych.app/index.html#/x?id=1', $pathname: '/Users/jane', $referrer: 'r' },
      $set_once: { $initial_current_url: 'file:///Users/jane' },
    });
    expect(page?.properties).toEqual({ $current_url: 'kermanych://app/settings/app-general', $pathname: '/settings/app-general' });
    expect(page?.$set_once).toEqual({ $initial_current_url: 'kermanych://app/settings/app-general' });
    const ex = t.sanitizeEvent({
      uuid: '2',
      event: '$exception',
      properties: { $exception_list: [{ stacktrace: { frames: [{ filename: '/Users/jane/Apps/Kermanych.app/x.js' }] } }] },
    });
    expect(JSON.stringify(ex?.properties)).toContain('/Users/~/Apps/Kermanych.app/x.js');
    expect(JSON.stringify(ex?.properties)).not.toContain('jane');
  });
});

describe('session events', () => {
  const s = (over: Partial<Session>): Session => ({ id: 's1', kind: 'task', status: 'thinking', ...over }) as Session;

  it('names a new session, its PR, its merge, its failure and its limit pause', async () => {
    const t = await load(undefined);
    expect(t.sessionEvents(undefined, s({ taskId: 't', native: true, runtime: 'claude-code' }))).toEqual([
      ['session_started', { runtime: 'claude-code', kind: 'task', role: 'none', from_task: true, multi_repo: false }],
    ]);
    expect(t.sessionEvents(s({}), s({ prOpened: true })).map(([e]) => e)).toEqual(['pr_opened']);
    expect(t.sessionEvents(s({ prOpened: true }), s({ prOpened: true })).map(([e]) => e)).toEqual([]);
    expect(t.sessionEvents(s({ status: 'in_review' }), s({ status: 'merged' })).map(([e]) => e)).toEqual(['session_merged']);
    expect(t.sessionEvents(s({}), s({ status: 'error', errorCode: 'omp_not_authenticated', minion: true }))).toEqual([
      ['session_failed', { runtime: 'kermanych', kind: 'task', role: 'minion', from_task: false, multi_repo: false, error_code: 'omp_not_authenticated' }],
    ]);
    expect(t.sessionEvents(s({}), s({ status: 'paused_limit' })).map(([e]) => e)).toEqual(['session_paused_by_limit']);
    expect(t.sessionEvents(s({ status: 'error' }), s({ status: 'error' }))).toEqual([]);
  });
});
