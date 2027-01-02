// apps/ui/src/stores/auth.ts
import { defineStore } from 'pinia';
import { markRaw, ref } from 'vue';
import { isAuthRetryableFetchError, type Session as SupabaseSession, type SupabaseClient } from '@supabase/supabase-js';
import {
  cloudEnv,
  createCloudClient,
  type Profile,
  getMyAgentProvider,
  setMyAgentProvider,
  getMyAgentLanguage,
  setMyAgentLanguage,
  getMySkillImprovementLevel,
  setMySkillImprovementLevel,
} from '@kermanych/cloud';
import type { AgentProvider, AgentLanguage, SkillImprovementLevel } from '@kermanych/core';
import { api, ApiError, setAuthToken, setUnauthorizedHandler } from '../lib/api';
import { claimUnownedEntries } from '../lib/account-storage';
import { IS_PREVIEW, PREVIEW_USER_ID } from '../lib/preview';
import { forgetUser, identifyUser, track } from '../lib/telemetry';
import { useOrchestrator } from './orchestrator';
import { globalTr } from '../boot/i18n';

// One Supabase client per renderer, built when this module is first imported —
// which boot/supabase.ts triggers before the first navigation. PKCE, session
// persisted in localStorage, detectSessionInUrl on, so the SDK owns sign-in and
// token refresh. The publishable/anon key is public; RLS is the authorization surface.
// NEVER remove the markRaw: the store exposes this client, and Pinia wraps a setup
// store's return in reactive(), whose deep unwrapping would strip the client's
// protected fields (no @kermanych/cloud helper would then accept `auth.client`) and
// put a Proxy around the realtime socket. Consumers — including Plan C's channels —
// must use it raw and must not re-wrap it.
const env = cloudEnv('ui', import.meta.env as unknown as Record<string, string | undefined>);
const client = markRaw(createCloudClient(env));

// Must match OAUTH_REDIRECT in src-electron/oauth-loopback.ts and the entry in
// supabase/config.toml additional_redirect_urls. A fixed port, because Supabase
// matches redirect URLs exactly.
const LOOPBACK_REDIRECT = 'http://127.0.0.1:53170/callback';

// The git hosts the login screen can offer, in display order. Each is a Supabase Auth OAuth
// provider; the screen shows only those the Supabase project has switched on.
export type SignInProvider = 'github' | 'gitlab' | 'bitbucket';
const SIGN_IN_PROVIDERS: readonly SignInProvider[] = ['github', 'gitlab', 'bitbucket'];

export const useAuth = defineStore('auth', () => {
  // `email` is what a workspace owner invites by (stores/projects.ts inviteMember), so the
  // first-run screen shows it to an account waiting for an invitation.
  const user = ref<{ id: string; email?: string } | null>(null);
  const profile = ref<Profile | null>(null);
  const accessToken = ref<string | null>(null);
  // The AI provider: the default launch mode (omp → «Керманич», claude-code / codex → that
  // harness's own TUI). null when unset or not read.
  const provider = ref<AgentProvider | null>(null);
  const language = ref<AgentLanguage | null>(null);
  // «Вдосконалювати навички» (docs/specs/2026-11-06-skill-improvement-reflection.md); null until
  // read (and in a preview, which has no cloud).
  const skillImprovementLevel = ref<SkillImprovementLevel | null>(null);
  // True only when the cloud read succeeded and no provider is stored: the one case the
  // onboarding gate in MainLayout asks. A failed read leaves it false — «Керманич» is the
  // default and no gate is raised over a cloud hiccup.
  const providerUnset = ref(false);
  // True while the account's provider is being read from the cloud after a fresh session, so
  // the gate does not flash up for a returning user during that read.
  const providerLoading = ref(false);
  // The user the current `provider` was read for. A failed re-read (a token refresh while the
  // cloud is unreachable) keeps that user's provider instead of dropping launches to «Керманич».
  let providerFor: string | undefined;
  // The providers the Supabase project has switched on, read from its public GET
  // /auth/v1/settings. GitHub until that read answers, and after a failed or empty one: it is
  // the provider every Kermanych backend has had from the start, so the screen always has a way in.
  const signInProviders = ref<SignInProvider[]>(['github']);
  // The provider the current session signed in with (Supabase's `app_metadata.provider`), for
  // product analytics; null while signed out.
  const signInProvider = ref<string | null>(null);
  // A start without a network (docs/specs/2027-01-02-keep-session-on-offline-startup.md): the
  // saved session has expired and could not be refreshed yet. Nobody is signed in, and nobody is
  // signed out either — /login says so and waits. Only init() raises it.
  const awaitingNetwork = ref(false);
  // The current user came back from that wait, not through a sign-in: the router returns to the
  // last page and records no `sign_in_completed`.
  const resumed = ref(false);

  let resolveReady: () => void = () => undefined;
  // Resolves once the initial session (if any) has been read and handed to the
  // local api. The router guard awaits it so there is no flash of /login.
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let initialized = false;
  // The token the local api has actually ACCEPTED. Deduping the handoff on this
  // rather than on `accessToken` keeps a signed-in boot to a single POST —
  // supabase-js re-emits INITIAL_SESSION with the same session right after
  // init()'s own getSession(), and tab-focus SIGNED_IN / USER_UPDATED repeat it
  // later — while still retrying a handoff that FAILED because the api was
  // still booting. That retry matters: the guard no longer adopts an unknown
  // bearer, so a dropped handoff would leave every later call 401.
  let handedOff: string | undefined;
  // The handoff in flight. An auth event and a 401 that carry the same token share it.
  let handing: { token: string; done: Promise<void> } | undefined;
  // The renewal in flight (renewHandoff): every request that met a 401 waits for this one.
  let renewing: Promise<boolean> | undefined;
  // Bumped by every apply(): a handoff that resolves after a NEWER auth event (a sign-out,
  // a fresher token) must not commit its now-stale session over that event's outcome.
  let applied = 0;
  // One sign-out at a time: a page firing several requests that all 401 must not start
  // several, the last of which could land after the operator has already signed back in.
  let signingOut: Promise<void> | undefined;
  // The attempt to refresh the saved session in flight (retrySession).
  let retrying: Promise<boolean> | undefined;
  // True while a desktop sign-in exchanges its code: a session that lands now is a sign-in, even
  // over a saved one that was waiting for the network.
  let exchanging = false;

  // Hand a token to the local api. Rejects when the api refused it or could not be reached.
  function handOver(token: string): Promise<void> {
    if (handing?.token === token) return handing.done;
    // A handoff a newer one has overtaken says nothing about what the api holds now.
    const done: Promise<void> = api
      .authSession(token)
      .then(() => {
        if (handing?.done === done) handedOff = token;
      })
      .finally(() => {
        if (handing?.done === done) handing = undefined;
      });
    handing = { token, done };
    return done;
  }

  // Mirror the Supabase session into this store AND into the local api. Called
  // on init and on every onAuthStateChange event (SIGNED_IN, TOKEN_REFRESHED,
  // SIGNED_OUT, USER_UPDATED).
  async function apply(session: SupabaseSession | null): Promise<void> {
    const mine = ++applied;
    if (session) {
      // Hand the token to the local api BEFORE adopting it. Setting `user` is what lets
      // the router into the app, and installing the token is what every request then
      // presents; doing either first sent the page's opening requests with a bearer the
      // api had not been told about yet — a 401, read as «session ended», and the
      // operator was bounced to /login right after signing in. Until the handoff lands,
      // requests keep the previous token, which the api still honours.
      const fresh = handedOff !== session.access_token;
      if (fresh) {
        try {
          await handOver(session.access_token);
        } catch {
          // The local api may still be booting (Electron starts it in-process).
          // `handedOff` stays behind, so the next auth event retries.
        }
        if (mine !== applied) return;
      }
      // Raised before `user` is set, so the gate never sees a signed-in user with an unread
      // provider.
      if (fresh) providerLoading.value = true;
      const meta = (session.user.user_metadata ?? {}) as {
        user_name?: string;
        full_name?: string;
        avatar_url?: string;
      };
      if (!user.value) resumed.value = awaitingNetwork.value && !exchanging;
      awaitingNetwork.value = false;
      // Before `user` is set: that is when the stores read this account's entries.
      if (user.value?.id !== session.user.id) claimUnownedEntries(session.user.id);
      user.value = { id: session.user.id, ...(session.user.email ? { email: session.user.email } : {}) };
      const appMeta = (session.user.app_metadata ?? {}) as { provider?: string };
      signInProvider.value = appMeta.provider ?? null;
      if (fresh) identifyUser(session.user.id, { sign_in_provider: signInProvider.value });
      profile.value = {
        id: session.user.id,
        // `exactOptionalPropertyTypes` is on: an explicit `undefined` is not the
        // same as an absent key, so only spread in what the provider actually sent. Only GitHub
        // sends `user_name`; GitLab and Bitbucket send a name and an avatar, and the UI falls
        // back to the name wherever it would show the @handle.
        ...(meta.user_name ? { githubUsername: meta.user_name } : {}),
        ...(meta.full_name ? { displayName: meta.full_name } : {}),
        ...(meta.avatar_url ? { avatarUrl: meta.avatar_url } : {}),
      };
      accessToken.value = session.access_token;
      setAuthToken(session.access_token);
      if (!fresh) return;
      // Best-effort provider load: never block the UI for a stale cloud read. A failed read never
      // raises the gate; it keeps what was read for this same user, and starts anyone else from
      // «Керманич».
      try {
        provider.value = await getMyAgentProvider(client);
        providerUnset.value = provider.value === null;
        providerFor = session.user.id;
        if (provider.value) identifyUser(session.user.id, { agent_provider: provider.value });
      } catch {
        if (providerFor !== session.user.id) {
          provider.value = null;
          providerUnset.value = false;
          providerFor = undefined;
        }
      } finally {
        providerLoading.value = false;
      }
      // Same best-effort load for the communication language.
      try {
        language.value = await getMyAgentLanguage(client);
      } catch {
        language.value = null;
      }
      try {
        skillImprovementLevel.value = await getMySkillImprovementLevel(client);
      } catch {
        skillImprovementLevel.value = null;
      }
      return;
    }

    const had = accessToken.value;
    if (user.value) track('signed_out');
    forgetUser();
    resumed.value = false;
    if (awaitingNetwork.value) {
      // The saved session is dead, so the cloud has answered: the providers can be read now.
      awaitingNetwork.value = false;
      void loadSignInProviders();
    }
    signInProvider.value = null;
    user.value = null;
    profile.value = null;
    accessToken.value = null;
    provider.value = null;
    providerUnset.value = false;
    providerFor = undefined;
    // Send the sign-out WHILE the token is still installed: the current bearer is one of the
    // proofs DELETE /api/auth/session takes. The desktop app's key is another, so the api forgets
    // the session even when it no longer knows this token.
    if (had) {
      try {
        await api.clearAuthSession();
      } catch {
        // The api is down: it starts again with this session and learns of the sign-out from the
        // next sign-in. Until then its scheduled runs say `not_signed_in` once the token expires.
      }
      // A sign-in that started while the DELETE was out owns the token now.
      if (mine !== applied) return;
    }
    handedOff = undefined;
    setAuthToken(undefined);
  }

  // A local call met a 401 on the token this ui holds. Usually the api has only lost track of it:
  // a sleep cut the answer to a handoff, and by the next one the api had forgotten the token the
  // ui was still using (docs/specs/2027-01-02-signout-after-sleep.md). So the Supabase session —
  // refreshed by getSession() when it has expired — is handed over again, and only the api's
  // refusal of it ends the session. An api or a cloud that cannot be reached ends nothing.
  // Resolves `true` when the api holds the session and the request is worth repeating.
  async function renewHandoff(): Promise<boolean> {
    const userId = user.value?.id;
    const live = () => userId !== undefined && user.value?.id === userId && !signingOut;
    if (!live()) return false;
    // The api has just said it does not hold it.
    handedOff = undefined;
    let token: string | undefined;
    try {
      const { data, error } = await client.auth.getSession();
      // An error is a refresh that failed: the network, or a dead refresh token — and then the
      // SDK has already sent SIGNED_OUT.
      if (error || !live()) return false;
      if (!data.session) {
        expire();
        return false;
      }
      // Another account signed in from another tab: its own auth event is on the way.
      if (data.session.user.id !== userId) return false;
      token = data.session.access_token;
      await handOver(token);
    } catch (e) {
      if (!token || !(e instanceof ApiError) || e.status === undefined || e.status >= 500) return false;
      // Refused. A token that expired or was replaced while the handoff was out (a sleep again) is
      // no longer the session's: only the refusal of the current one counts.
      const now = await client.auth.getSession().catch(() => undefined);
      const current = now?.data.session?.access_token;
      if (live() && current === token) expire();
      return live() && current !== undefined && handedOff === current;
    }
    if (!live()) return false;
    // The session may hold a fresher token than this ui; the auth event that brought it does the
    // rest of apply().
    if (handedOff === token) {
      accessToken.value = token;
      setAuthToken(token);
    }
    return true;
  }

  function expire(): void {
    track('session_expired');
    useOrchestrator().notify(globalTr.t('common.notify.sessionExpired'), 'error');
    void signOut();
  }

  // Ask the cloud for the saved session now: the window's `online` event and «Спробувати зараз».
  // Resolves `false` while the cloud still cannot be reached. One attempt at a time; auth-js
  // repeats the request itself for about 25 s before it gives up.
  function retrySession(): Promise<boolean> {
    return (retrying ??= (async () => {
      if (!awaitingNetwork.value) return true;
      // For 60 s after a failed refresh auth-js 2.112.3 answers from this protected cache without a
      // request, and no public call skips it: without the reset a retry would do nothing.
      Object.assign(client.auth, { lastRefreshFailure: null });
      const { data, error } = await client.auth.getSession();
      if (isAuthRetryableFetchError(error)) return false;
      if (data.session) await apply(data.session);
      // The storage was emptied meanwhile. A refused refresh needs nothing here: auth-js has
      // already sent SIGNED_OUT.
      else if (!error && awaitingNetwork.value) await apply(null);
      return true;
    })().finally(() => {
      retrying = undefined;
    }));
  }

  async function loadSignInProviders(): Promise<void> {
    try {
      const res = await fetch(`${env.url}/auth/v1/settings`, { headers: { apikey: env.apiKey } });
      if (!res.ok) return;
      const { external } = (await res.json()) as { external?: Partial<Record<string, boolean>> };
      const on = SIGN_IN_PROVIDERS.filter((p) => external?.[p] === true);
      if (on.length) signInProviders.value = on;
    } catch {
      // Offline or the project is down: GitHub stays, and signing in fails with its own error.
    }
  }

  async function init(): Promise<void> {
    if (initialized) return ready;
    initialized = true;
    // A preview never signs in: its api admits this page's requests as this demo user, and no
    // OAuth redirect can come back to its random port (lib/preview.ts). Adopt that user
    // and stop — the Supabase client is left untouched (no session to read, no token to
    // hand over), and deliberately no 401 handler is installed: a preview must never
    // bounce itself to a login screen. `profile` stays null, which is the truth here.
    //
    // Seed the provider too: a preview has no cloud to persist a choice against
    // (chooseProvider would throw on the missing Supabase project). `omp` is the default the
    // rest of the UI falls back to; no real agent work runs in a preview anyway.
    if (IS_PREVIEW) {
      user.value = { id: PREVIEW_USER_ID };
      provider.value = 'omp';
      resolveReady();
      return ready;
    }
    // Not awaited: the login screen renders GitHub at once and adds the others when this lands.
    void loadSignInProviders();
    // One renewal at a time, however many requests met a 401.
    setUnauthorizedHandler(
      () =>
        (renewing ??= renewHandoff().finally(() => {
          renewing = undefined;
        })),
    );
    try {
      const { data, error } = await client.auth.getSession();
      if (isAuthRetryableFetchError(error)) {
        // The session stays in the storage; auth-js removes it only when the cloud refuses it.
        awaitingNetwork.value = true;
        window.addEventListener('online', () => {
          if (awaitingNetwork.value) retrySession().catch((e) => console.error('[auth] retry failed', e));
        });
      } else {
        await apply(data.session);
      }
      client.auth.onAuthStateChange((event, session) => {
        // Sent once on subscribing. Its `null` also means «could not be refreshed», and the read
        // above already knows which it is; the end of a session comes as SIGNED_OUT.
        if (event === 'INITIAL_SESSION' && !session) return;
        void apply(session);
      });
      // The desktop app keeps the session refreshing while its window is hidden
      // (docs/specs/2026-10-23-minion-auto-run.md, decision 13). auth-js 2.112.3 stops its
      // refresh ticker while `document.visibilityState` is `hidden`; a minimised or covered
      // window would then let the token the local api holds expire within the hour, and with it
      // the status pushes of every session and the «Посіпака» claims. `startAutoRefresh()` keeps
      // the ticker running and drops that visibility handling — only once `initialize()` has
      // finished, which `getSession()` awaits: its last step registers the visibility handling
      // again. A browser tab keeps the default: there the minion works only while the tab is
      // visible.
      if (window.kermanych) await client.auth.startAutoRefresh();
    } catch (e) {
      // boot/supabase.ts awaits init(); rethrowing would take the whole app
      // down over a storage hiccup. A signed-out app that still renders /login
      // is strictly better than a dead boot.
      console.error('[auth] init failed, continuing signed out', e);
    } finally {
      // ALWAYS settle. getSession() can reject (NavigatorLock acquire timeout,
      // blocked storage), and router/index.ts awaits `ready` in every
      // beforeEach — an unsettled promise is a permanently blank screen that a
      // reload cannot fix. Failing leaves `user` null, so the guard sends the
      // user to /login, which is the honest fallback.
      resolveReady();
    }
    return ready;
  }

  async function signIn(provider: SignInProvider): Promise<void> {
    const startOAuth = window.kermanych?.startOAuth;
    if (startOAuth) {
      // Desktop: build the authorize URL here (the PKCE verifier must stay in
      // this renderer's storage), let main open the system browser and catch the
      // loopback redirect, then finish the exchange here.
      const { data, error } = await client.auth.signInWithOAuth({
        provider,
        options: { redirectTo: LOOPBACK_REDIRECT, skipBrowserRedirect: true },
      });
      if (error) throw error;
      if (!data.url) throw new Error(globalTr.t('errors.oauth_no_url'));
      const { code } = await startOAuth(data.url);
      // Pass the flowId back: v2 stores the PKCE verifier per flow at
      // `${storageKey}-flow-${flowId}-code-verifier`, and the fixed legacy key
      // only mirrors the most recent flow. Same client instance, same storage —
      // that is why the exchange happens here and not in the main process.
      exchanging = true;
      try {
        const exchanged = await client.auth.exchangeCodeForSession(
          code,
          data.flowId ? { flowId: data.flowId } : undefined,
        );
        if (exchanged.error) throw exchanged.error;
        // The new session replaced the saved one; its auth event may still be on the way to `user`.
        awaitingNetwork.value = false;
      } finally {
        exchanging = false;
      }
      return;
    }
    // Browser: a plain redirect. detectSessionInUrl finishes the exchange when
    // the tab comes back (the code arrives as ?code=… ahead of the hash route).
    const { error } = await client.auth.signInWithOAuth({
      provider,
      options: { redirectTo: `${window.location.origin}/#/auth/callback` },
    });
    if (error) throw error;
  }

  async function signOut(): Promise<void> {
    signingOut ??= (async () => {
      try {
        await client.auth.signOut();
        await apply(null);
      } finally {
        signingOut = undefined;
      }
    })();
    return signingOut;
  }

  async function chooseProvider(next: AgentProvider): Promise<void> {
    await setMyAgentProvider(client, next);   // cloud = source of truth
    track('ai_provider_chosen', { provider: next, first_run: providerUnset.value });
    if (user.value) identifyUser(user.value.id, { agent_provider: next });
    provider.value = next;
    providerUnset.value = false;
    providerFor = user.value?.id;
  }

  async function chooseLanguage(lang: AgentLanguage): Promise<void> {
    await setMyAgentLanguage(client, lang);   // cloud = source of truth
    await api.setAccountLanguage(lang);        // refresh local API cache
    language.value = lang;
    // No model refetch: the language directive is a launch-time system-prompt append, not a
    // catalog dimension.
  }

  async function chooseSkillImprovementLevel(level: SkillImprovementLevel): Promise<void> {
    await setMySkillImprovementLevel(client, level);   // cloud = source of truth
    await api.setAccountSkillImprovementLevel(level);  // refresh local API cache
    skillImprovementLevel.value = level;
  }

  return {
    client,
    user,
    profile,
    accessToken,
    provider,
    providerUnset,
    providerLoading,
    language,
    skillImprovementLevel,
    ready,
    init,
    signInProviders,
    signInProvider,
    awaitingNetwork,
    resumed,
    retrySession,
    signIn,
    signOut,
    chooseProvider,
    chooseLanguage,
    chooseSkillImprovementLevel,
  };
});
