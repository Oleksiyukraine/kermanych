// @vitest-environment happy-dom
// Where the router takes the operator when a session appears, and what it records: a sign-in goes to
// «Агенти», a saved session that waited for the network goes back to the last page
// (docs/specs/2027-01-02-keep-session-on-offline-startup.md).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import type { Router } from 'vue-router';

const h = vi.hoisted(() => ({ track: [] as string[], auth: undefined as unknown }));

vi.mock('../src/stores/auth', () => ({ useAuth: () => h.auth }));
vi.mock('../src/lib/telemetry', () => ({ track: (e: string) => void h.track.push(e), trackScreen: () => undefined }));
vi.mock('../src/router/routes', () => {
  const component = { render: () => null };
  return {
    default: [
      { path: '/login', name: 'login', component, meta: { public: true } },
      { path: '/auth/callback', name: 'auth-callback', component, meta: { public: true } },
      { path: '/', name: 'agents', component },
      { path: '/board', name: 'board', component },
    ],
  };
});

import defineRouter from '../src/router';

type Auth = { ready: Promise<void>; user: { id: string } | null; resumed: boolean; signInProvider: string };
let auth: Auth;

async function open(path: string): Promise<Router> {
  window.location.hash = '';
  const router = (defineRouter as unknown as (ctx: object) => Router)({ store: {} });
  await router.push(path);
  return router;
}

beforeEach(() => {
  localStorage.clear();
  h.track.length = 0;
  h.auth = auth = reactive({ ready: Promise.resolve(), user: null, resumed: false, signInProvider: 'github' });
});

describe('a session that appears on /login', () => {
  it('returns to the last page and records no sign-in when it waited for the network', async () => {
    localStorage.setItem('kermanych.lastRoute', '/board?card=7');
    const router = await open('/');
    expect(router.currentRoute.value.name).toBe('login');

    Object.assign(auth, { resumed: true, user: { id: 'u1' } });
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/board?card=7'));
    expect(h.track).toEqual([]);
  });

  it.each([null, '/login'])('opens «Агенти» when it waited and the last page is %s', async (last) => {
    if (last) localStorage.setItem('kermanych.lastRoute', last);
    const router = await open('/');
    Object.assign(auth, { resumed: true, user: { id: 'u1' } });
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('agents'));
    expect(h.track).toEqual([]);
  });

  it('opens «Агенти» and records the sign-in after a real one', async () => {
    localStorage.setItem('kermanych.lastRoute', '/board');
    const router = await open('/');
    auth.user = { id: 'u1' };
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('agents'));
    expect(h.track).toEqual(['sign_in_completed']);
  });
});

describe('a start with a live session', () => {
  it.each(['/', '/login'])('opens the last page from %s', async (path) => {
    localStorage.setItem('kermanych.lastRoute', '/board');
    auth.user = { id: 'u1' };
    const router = await open(path);
    expect(router.currentRoute.value.name).toBe('board');
    expect(h.track).toEqual([]);
  });

  it('records the sign-in on the browser return from the git host', async () => {
    localStorage.setItem('kermanych.lastRoute', '/board');
    auth.user = { id: 'u1' };
    const router = await open('/auth/callback');
    expect(router.currentRoute.value.name).toBe('board');
    expect(h.track).toEqual(['sign_in_completed']);
  });
});
