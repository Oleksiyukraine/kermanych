// A 401 of the local api and the operator's session (docs/specs/2027-01-02-signout-after-sleep.md):
// the ui hands its Supabase session over once more, and only the api's refusal of it signs out. The
// real store and the real lib/api run against a fake Supabase client and a local api that keeps the
// current token and the one it replaced, as AuthService does.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { watch } from 'vue';

type FakeSession = { access_token: string; user: { id: string } };

const h = vi.hoisted(() => {
  // lib/api reads the desktop bridge when it is first imported.
  (globalThis as { window?: unknown }).window = { kermanych: { apiBase: 'http://api.test/api', uiKey: 'ui-key' } };
  return {
    track: [] as string[],
    toasts: [] as string[],
    emit: (() => undefined) as (event: string, session: unknown) => void,
    getSession: undefined as unknown as () => Promise<{ data: { session: unknown }; error: unknown }>,
  };
});

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: false, PREVIEW_USER_ID: 'preview' }));
vi.mock('../src/lib/telemetry', () => ({
  track: (event: string) => void h.track.push(event),
  trackApiFailure: () => undefined,
  identifyUser: () => undefined,
  forgetUser: () => undefined,
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => ({ notify: (m: string) => void h.toasts.push(m) }) }));
vi.mock('@kermanych/cloud', () => ({
  cloudEnv: () => ({ url: 'https://cloud.test', apiKey: 'key' }),
  createCloudClient: () => ({
    auth: {
      getSession: () => h.getSession(),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => void (h.emit = cb),
      startAutoRefresh: async () => undefined,
      signOut: async () => {
        session = null;
        h.emit('SIGNED_OUT', null);
        return { error: null };
      },
    },
  }),
  getMyAgentProvider: async () => null,
  setMyAgentProvider: async () => undefined,
  getMyAgentLanguage: async () => null,
  setMyAgentLanguage: async () => undefined,
  getMySkillImprovementLevel: async () => null,
  setMySkillImprovementLevel: async () => undefined,
}));

import { api, getAuthToken } from '../src/lib/api';
import { useAuth } from '../src/stores/auth';

const sessionOf = (token: string, id = 'u1'): FakeSession => ({ access_token: token, user: { id } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

// What Supabase holds.
let session: FakeSession | null = null;
// The local api.
let local: { current?: string | undefined; superseded?: string | undefined };
// What it does with a handoff instead of taking it, by token; and the handoffs and sign-outs it got.
let onHandoff: Map<string, () => Promise<Response>>;
let handoffs: string[];
let signOuts: { authorization: string | undefined; key: string | undefined }[];

function adopt(token: string): Response {
  if (local.current !== token) local = { current: token, superseded: local.current };
  return json(201, { userId: 'u1' });
}

async function server(url: string, init: RequestInit = {}): Promise<Response> {
  // A real fetch never reaches the server before it returns.
  await Promise.resolve();
  if (url.startsWith('https://cloud.test')) return json(200, {});
  const headers = (init.headers ?? {}) as Record<string, string>;
  const bearer = headers.authorization?.slice('Bearer '.length);
  const known = bearer !== undefined && (bearer === local.current || bearer === local.superseded);
  if (url.endsWith('/auth/session')) {
    if (!known && headers['x-kermanych-ui-key'] !== 'ui-key') return json(403, { message: 'the session handoff must come from the Kermanych ui' });
    if (init.method === 'DELETE') {
      signOuts.push({ authorization: bearer, key: headers['x-kermanych-ui-key'] });
      local = {};
      return json(200, { ok: true });
    }
    const token = (JSON.parse(init.body as string) as { accessToken: string }).accessToken;
    handoffs.push(token);
    return (await onHandoff.get(token)?.()) ?? adopt(token);
  }
  return known ? json(200, []) : json(401, { message: 'invalid access token' });
}

// The Supabase client refreshed the session.
function refreshed(token: string): void {
  session = sessionOf(token);
  h.emit('TOKEN_REFRESHED', session);
}

async function signedIn(token = 'A') {
  session = sessionOf(token);
  const auth = useAuth();
  await auth.init();
  expect(auth.user?.id).toBe('u1');
  handoffs = [];
  return auth;
}

beforeEach(() => {
  setActivePinia(createPinia());
  session = null;
  local = {};
  onHandoff = new Map();
  handoffs = [];
  signOuts = [];
  h.track.length = 0;
  h.toasts.length = 0;
  h.getSession = async () => ({ data: { session }, error: null });
  vi.stubGlobal('fetch', vi.fn(server));
});
afterEach(() => vi.unstubAllGlobals());

const staysIn = (auth: ReturnType<typeof useAuth>) => {
  expect(auth.user?.id).toBe('u1');
  expect(h.track).not.toContain('session_expired');
  expect(h.track).not.toContain('signed_out');
  expect(h.toasts).toEqual([]);
  expect(signOuts).toEqual([]);
};

describe('a 401 of the local api', () => {
  it('keeps the operator signed in when the answer to a handoff was lost and another token followed', async () => {
    const auth = await signedIn('A');
    // The api took B, but the ui never heard of it; then C comes, and A is forgotten.
    onHandoff.set('B', () => {
      adopt('B');
      return Promise.withResolvers<Response>().promise;
    });
    refreshed('B');
    await vi.waitFor(() => expect(local.current).toBe('B'));
    const answer = Promise.withResolvers<void>();
    onHandoff.set('C', async () => {
      const taken = adopt('C');
      await answer.promise;
      return taken;
    });
    refreshed('C');
    await vi.waitFor(() => expect(local).toEqual({ current: 'C', superseded: 'B' }));

    // Still on A: the api no longer knows it.
    expect(getAuthToken()).toBe('A');
    const calls = Promise.all([api.listProjects(), api.listProjects(), api.listProjects()]);
    await sleep(0);
    answer.resolve();
    await expect(calls).resolves.toEqual([[], [], []]);
    expect(handoffs).toEqual(['B', 'C']);
    expect(getAuthToken()).toBe('C');
    staysIn(auth);
  });

  it('hands the session over once for any number of refused requests', async () => {
    const auth = await signedIn('A');
    local = {};
    await expect(Promise.all([api.listProjects(), api.listProjects(), api.listProjects()])).resolves.toEqual([[], [], []]);
    expect(handoffs).toEqual(['A']);
    staysIn(auth);
  });

  it('hands over the token Supabase holds now, not the one the ui was left with', async () => {
    const auth = await signedIn('A');
    local = {};
    session = sessionOf('B');
    await expect(api.listProjects()).resolves.toEqual([]);
    expect(handoffs).toEqual(['B']);
    expect(getAuthToken()).toBe('B');
    expect(auth.accessToken).toBe('B');
    staysIn(auth);
  });

  it('signs out once, and tells the api, when the api refuses the handoff too', async () => {
    const auth = await signedIn('A');
    // The api holds a session this ui knows nothing of.
    local = { current: 'X' };
    onHandoff.set('A', async () => json(400, { message: 'JWT has expired' }));
    const results = await Promise.allSettled([api.listProjects(), api.listProjects()]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    await vi.waitFor(() => expect(getAuthToken()).toBeUndefined());
    expect(auth.user).toBeNull();
    expect(handoffs).toEqual(['A']);
    expect(h.track.filter((e) => e === 'session_expired')).toHaveLength(1);
    expect(h.toasts).toEqual(['common.notify.sessionExpired']);
    expect(signOuts).toEqual([{ authorization: 'A', key: 'ui-key' }]);
    expect(local).toEqual({});
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['cannot ask the cloud', async () => json(503, { message: 'fetch failed' })],
  ])('does not sign out when the api %s, and recovers on a later request', async (_why, fail) => {
    const auth = await signedIn('A');
    local = {};
    onHandoff.set('A', fail);
    await expect(api.listProjects()).rejects.toThrow('invalid access token');
    staysIn(auth);
    onHandoff.clear();
    await expect(api.listProjects()).resolves.toEqual([]);
    staysIn(auth);
  });

  it('does not sign out when the expired token cannot be refreshed for lack of network', async () => {
    const auth = await signedIn('A');
    local = {};
    h.getSession = async () => ({ data: { session: null }, error: new Error('Failed to fetch') });
    await expect(api.listProjects()).rejects.toThrow('invalid access token');
    expect(handoffs).toEqual([]);
    staysIn(auth);
  });

  it('does not take the refusal of a token that was replaced meanwhile for the end of the session', async () => {
    const auth = await signedIn('A');
    local = {};
    // The machine slept through the handoff: A expired, Supabase refreshed it, the api took B.
    onHandoff.set('A', async () => {
      refreshed('B');
      await vi.waitFor(() => expect(getAuthToken()).toBe('B'));
      return json(400, { message: 'JWT has expired' });
    });
    await expect(api.listProjects()).resolves.toEqual([]);
    staysIn(auth);
  });

  it('does not hand the session over while the operator is signing out', async () => {
    const auth = await signedIn('A');
    local = { current: 'X' };
    const read = Promise.withResolvers<void>();
    h.getSession = async () => {
      const held = session;
      await read.promise;
      return { data: { session: held }, error: null };
    };
    const call = api.listProjects();
    await sleep(0);
    const out = auth.signOut();
    read.resolve();
    await expect(call).rejects.toThrow();
    await out;
    expect(handoffs).toEqual([]);
    expect(local).toEqual({});
    expect(auth.user).toBeNull();
    expect(h.track).not.toContain('session_expired');
  });
});

// docs/specs/2027-01-02-isolate-account-data-on-switch.md
it('hands the entries without an account to the first user before anyone reads them, once', async () => {
  const data = new Map([['kermanych.promptHistory', '["old"]']]);
  vi.stubGlobal('localStorage', {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  });
  const auth = useAuth();
  let seen: string | undefined;
  watch(() => auth.user?.id, (id) => { seen ??= data.get(`kermanych.promptHistory.${id}`); }, { flush: 'sync' });
  await signedIn('A');
  expect(seen).toBe('["old"]');
  expect([...data.keys()]).toEqual(['kermanych.promptHistory.u1']);
  // A refreshed token of the same user is not a sign-in.
  data.set('kermanych.drafts', '{}');
  refreshed('B');
  await vi.waitFor(() => expect(getAuthToken()).toBe('B'));
  expect(data.has('kermanych.drafts')).toBe(true);
});
