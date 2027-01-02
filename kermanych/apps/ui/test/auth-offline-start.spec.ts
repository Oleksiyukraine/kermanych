// @vitest-environment happy-dom
// A start without a network (docs/specs/2027-01-02-keep-session-on-offline-startup.md). The store runs
// on the installed auth-js, whose behaviour the wait relies on: what a failed refresh answers, what
// it leaves in the storage, and the 60 s in which it repeats a failure without asking.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type * as Cloud from '@kermanych/cloud';

const h = vi.hoisted(() => ({
  track: [] as string[],
  startOAuth: (() => Promise.reject(new Error('no sign-in expected'))) as (url: string) => Promise<{ code: string }>,
}));
vi.hoisted(() => {
  // lib/api reads the desktop bridge when it is first imported.
  Object.assign(window, { kermanych: { apiBase: 'http://api.test/api', uiKey: 'ui-key', startOAuth: (url: string) => h.startOAuth(url) } });
});

vi.mock('../src/boot/i18n', () => ({ globalTr: { t: (k: string) => k, te: () => false } }));
vi.mock('../src/lib/preview', () => ({ IS_PREVIEW: false, PREVIEW_USER_ID: 'preview' }));
vi.mock('../src/lib/telemetry', () => ({
  track: (event: string) => void h.track.push(event),
  trackApiFailure: () => undefined,
  identifyUser: () => undefined,
  forgetUser: () => undefined,
}));
vi.mock('../src/stores/orchestrator', () => ({ useOrchestrator: () => ({ notify: () => undefined }) }));
vi.mock('@kermanych/cloud', async (original) => ({
  ...(await original<typeof Cloud>()),
  cloudEnv: () => ({ url: 'https://cloud.test', apiKey: 'key' }),
  getMyAgentProvider: async () => 'omp',
  getMyAgentLanguage: async () => null,
  getMySkillImprovementLevel: async () => null,
}));

const STORAGE_KEY = 'sb-cloud-auth-token';
// Longer than the 25 s auth-js spends on one refresh, shorter than its 60 s of repeating a failure.
const ONE_ATTEMPT = 26_000;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const granted = (access_token: string, id = 'u1') =>
  json(200, {
    access_token,
    refresh_token: `refresh-${access_token}`,
    token_type: 'bearer',
    expires_in: 3600,
    user: { id, app_metadata: { provider: 'github' }, user_metadata: {} },
  });

// What the cloud answers to a refresh, and how many it got.
let refresh: () => Response;
let refreshes: number;
let providers: Record<string, boolean>;

const offline = (): Response => {
  throw new TypeError('Failed to fetch');
};

async function server(input: string | URL | Request): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('grant_type=refresh_token')) {
    refreshes++;
    return refresh();
  }
  if (url.includes('grant_type=pkce')) return granted('signed-in', 'u2');
  if (url.endsWith('/auth/v1/settings')) return refresh === offline ? offline() : json(200, { external: providers });
  return json(200, {});
}

function save(expiresInSeconds: number): void {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      access_token: 'saved',
      refresh_token: 'refresh-saved',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
      user: { id: 'u1', app_metadata: { provider: 'github' }, user_metadata: {} },
    }),
  );
}

let client: { auth: { dispose(): Promise<void> } } | undefined;
// Ends the window of a launch: its `online` listeners would otherwise answer in the next test.
let closing: AbortController;

// A launch of the app. Imported here, not at the top: the store's module builds its client on
// import, and every launch needs a client of its own.
async function launch() {
  vi.resetModules();
  setActivePinia(createPinia());
  const { useAuth } = await import('../src/stores/auth');
  const auth = useAuth();
  client = auth.client;
  const ready = auth.init();
  await vi.advanceTimersByTimeAsync(ONE_ATTEMPT);
  await ready;
  return auth;
}

async function launchOffline() {
  save(-600);
  refresh = offline;
  const auth = await launch();
  expect(auth.awaitingNetwork).toBe(true);
  refreshes = 0;
  return auth;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  closing = new AbortController();
  const listen = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject) =>
    listen(type, listener, { signal: closing.signal }),
  );
  localStorage.clear();
  h.track.length = 0;
  refresh = () => granted('fresh');
  refreshes = 0;
  providers = { github: true };
  vi.stubGlobal('fetch', vi.fn(server));
});
afterEach(async () => {
  closing.abort();
  await client?.auth.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a start with a saved session', () => {
  it('waits for the network instead of ending the session it could not refresh', async () => {
    const auth = await launchOffline();
    expect(auth.user).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toContain('refresh-saved');
  });

  it('waits also when the cloud answers with a server error', async () => {
    save(-600);
    refresh = () => json(503, { message: 'unavailable' });
    const auth = await launch();
    expect(auth.awaitingNetwork).toBe(true);
  });

  it('signs in as before when the network is there', async () => {
    save(-600);
    const auth = await launch();
    expect(auth.user?.id).toBe('u1');
    expect(auth.awaitingNetwork).toBe(false);
    expect(auth.resumed).toBe(false);
  });

  it('is signed out as before with an empty storage, network or not', async () => {
    refresh = offline;
    const auth = await launch();
    expect(auth.user).toBeNull();
    expect(auth.awaitingNetwork).toBe(false);
  });

  it('is signed out as before when the cloud refuses the saved session at once', async () => {
    save(-600);
    refresh = () => json(400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' });
    const auth = await launch();
    expect(auth.user).toBeNull();
    expect(auth.awaitingNetwork).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('while it waits', () => {
  it('asks the cloud right away on `online`, and the user appears as resumed', async () => {
    const auth = await launchOffline();
    refresh = () => granted('fresh');
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(10);
    expect(refreshes).toBe(1);
    expect(auth.user?.id).toBe('u1');
    expect(auth.accessToken).toBe('fresh');
    expect(auth.awaitingNetwork).toBe(false);
    expect(auth.resumed).toBe(true);
  });

  it('asks right away on the button, and says whether the cloud answered', async () => {
    const auth = await launchOffline();
    const failed = auth.retrySession();
    await vi.advanceTimersByTimeAsync(ONE_ATTEMPT);
    await expect(failed).resolves.toBe(false);
    expect(auth.awaitingNetwork).toBe(true);

    refresh = () => granted('fresh');
    const done = auth.retrySession();
    await vi.advanceTimersByTimeAsync(10);
    await expect(done).resolves.toBe(true);
    expect(auth.user?.id).toBe('u1');
  });

  it('runs one attempt for the button and `online` together', async () => {
    const auth = await launchOffline();
    refresh = () => granted('fresh');
    const pressed = [auth.retrySession(), auth.retrySession()];
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(10);
    await Promise.all(pressed);
    expect(refreshes).toBe(1);
  });

  it('comes back by itself through the auto refresh of auth-js', async () => {
    const auth = await launchOffline();
    refresh = () => granted('fresh');
    await vi.advanceTimersByTimeAsync(91_000);
    expect(auth.user?.id).toBe('u1');
    expect(auth.resumed).toBe(true);
  });

  it('turns into the plain signed-out state, with every provider, when the cloud refuses the session', async () => {
    const auth = await launchOffline();
    providers = { github: true, gitlab: true };
    refresh = () => json(400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' });
    const done = auth.retrySession();
    await vi.advanceTimersByTimeAsync(10);
    await done;
    expect(auth.user).toBeNull();
    expect(auth.awaitingNetwork).toBe(false);
    expect(auth.signInProviders).toEqual(['github', 'gitlab']);
    expect(h.track).toEqual([]);
  });

  it('takes a sign-in with another account for a sign-in, not for the saved session coming back', async () => {
    const auth = await launchOffline();
    h.startOAuth = async () => ({ code: 'code' });
    vi.useRealTimers();
    await auth.signIn('github');
    await vi.waitFor(() => expect(auth.user?.id).toBe('u2'));
    expect(auth.awaitingNetwork).toBe(false);
    expect(auth.resumed).toBe(false);
  });

  it('forgets that the user was resumed once they sign out', async () => {
    const auth = await launchOffline();
    refresh = () => granted('fresh');
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(10);
    await auth.signOut();
    expect(auth.user).toBeNull();
    expect(auth.resumed).toBe(false);
    expect(auth.awaitingNetwork).toBe(false);
  });
});
