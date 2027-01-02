# A start without a network keeps the session and waits

- **Date:** 2027-01-02
- **Branch:** `feature/keep-session-on-offline-startup`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `0c241f55-21ef-4af0-89de-b8f2e12025ba`, met while working on
  [signout-after-sleep](./2027-01-02-signout-after-sleep.md).

## Goal

An app started right after a wake, with an expired token and no network yet, showed the sign-in
screen, though the Supabase session was alive. It must say that the session is saved, and come back to
the operator's page by itself once the network is there.

## Context (before the change)

- `init()` in `stores/auth.ts` read only `data` of `getSession()`, so a refresh the network broke looked
  like an empty storage.
- When auth-js later refreshed the token, the watcher in `router/index.ts` took the appearing user for a
  sign-in: `sign_in_completed`, and «Агенти» instead of the last page.

### What the installed `@supabase/auth-js` 2.112.3 does

Reproduced with a storage that holds an expired token and a scripted `fetch`:

| The cloud's answer to the refresh | `getSession()` | Session in the storage | Time, requests |
|---|---|---|---|
| `fetch` fails | `session: null`, `AuthRetryableFetchError` | kept | 25.4 s, 8 |
| `503`; `200` with an HTML page | the same | kept | 25.4 s, 8 |
| `400 refresh_token_not_found` | `session: null`, `error: null` (the client's own start has already removed it) | removed | at once, 1 |
| `403` with an HTML page | the same | removed | at once, 1 |

The finding's claim holds. Three facts it does not mention shaped the change:

- **The answer takes 25 s:** auth-js repeats the request with growing pauses first.
- **For 60 s after a failure it answers from a cache, without a request.** `getSession()` and
  `refreshSession()` both did so with the network already back. Dropping the protected field
  `lastRefreshFailure` made the next call ask at once.
- **`onAuthStateChange` starts with `INITIAL_SESSION` and `null`** in this state, the same as for an empty
  storage.

## Decisions

1. **Three states.** `awaitingNetwork` in the store: nobody is signed in, and nobody is signed out.
   Only `init()` raises it, on `AuthRetryableFetchError`. A session ends it, and so does `SIGNED_OUT`
   (the cloud refused the refresh token), which leaves the plain sign-in screen. A server error of the
   cloud counts as «no connection» too.
2. **The same `/login`, another message.** The session is saved, the app will sign in by itself, «Спробувати
   зараз»; the sign-in buttons stay below for another account.
3. **Attempts:** auth-js's own refresh as before, the window's `online` event and the button. The last two
   share one attempt (`retrySession`) and drop the 60 s cache first; otherwise both would do nothing right
   after a failure. The field is protected, so the tests run on the real auth-js and fail if an update
   renames it. In the app the retry would then only wait the 60 s out.
   - Rejected: a second Supabase client for the retry. It brings its own refresh ticker and a second
     refresh of the same token.
4. **A `null` `INITIAL_SESSION` is ignored.** `init()` has just read the session and knows which `null` it
   is; the end of a session comes as `SIGNED_OUT`.
5. **Coming back is no sign-in.** `resumed` tells the router: the last page (`lastPage()`, shared with the
   usual start), «Агенти» when there is none, and no `sign_in_completed`. A desktop sign-in made from this
   screen is a sign-in, also over a saved session.
6. **Entering the state does not run the sign-out path:** the analytics person is not reset and the local
   api is not told anything.
7. **The sign-in providers are read again** when the saved session turns out dead: the first read failed
   together with the network, and GitLab or Bitbucket would be missing.

## Changes

- `apps/ui/src/stores/auth.ts` — `awaitingNetwork`, `resumed`, `retrySession`, `init`.
- `apps/ui/src/router/index.ts` — `lastPage`, the watcher's branch for a resumed session.
- `apps/ui/src/pages/LoginPage.vue`, `i18n/{uk,en}/index.ts` — the message and the button.
- `apps/ui/vitest.config.ts` — Quasar's alias `#q-app/wrappers`, so that a test can load the router.
- Unchanged: `renewHandoff`, the 401 handler, `apps/api`. A preview has no cloud session and returns from
  `init()` before any of this. The browser build behaves the same.

## Limits

- The message appears about 25 s after the start, after the splash: that is how long auth-js tries. A
  network that returns meanwhile signs in without showing the screen. A press without a network spins as
  long.
- An attempt in flight when the network returns asks again after its current pause, 13 s at most.
- A network that answers the refresh itself with a `4xx` (a hotel's sign-in page) still ends the session:
  auth-js removes it.
- If the saved session comes back while a sign-in with another account is open in the browser, the app
  opens with the saved account, and then switches without a `sign_in_completed`.
- The stores that are emptied when `auth.user?.id` changes lose nothing here: the state exists only at the
  start, when they are still empty.

## Verification

- `apps/ui`, `vitest run --maxWorkers=4` on `auth-offline-start` (new, the store on the real auth-js),
  `router-session` (new, the real router), `auth-store`, `api-auth`, `i18n-compile`, `telemetry`:
  52 passed.
- `vue-tsc --noEmit` in `apps/ui`: clean.
- Live, in a browser: `quasar dev` and the built api (its own `HOME`, database and ports) against a local
  stand-in for Supabase (ES256 tokens, a JWKS). «No network» was the stand-in being down.
  - An expired session, no cloud: the message after about 25 s.
  - «Спробувати зараз» without the cloud: a spinner, then the toast. With the cloud back during the attempt:
    the last page, «Дошка».
  - The cloud back right after a failure, then `online` (dispatched by hand): one refresh request, and the
    last page, settings, 175 ms later; the plain sign-in screen did not flash in between.
- **Not verified live:** the desktop app, a real sleep and a real loss of the network, the hosted Supabase.
  The live preview does not sign in to the cloud, so the screen cannot be seen there.

## Documentation impact

- `kermanych/README.md`: «The shared board (cloud)» → «Start here» — a start without a network.
- `docs/analytics/tracking-plan.md`: when `sign_in_completed` is not sent.
