# A sleep no longer signs the operator out, and a sign-out reaches the api

- **Date:** 2027-01-02
- **Branch:** `feature/fix-signout-after-mac-sleep`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `4e48a0aa-1881-4fa2-9912-27464f508e04` (Supabase and PostHog timelines of 25–31.12).

## Goal

After a Mac's sleep the app signed the operator out by itself, and the local api stayed signed in with
a token nobody refreshed. «Розклад» then failed with «немає зв’язку з хмарою», though the cure was to
sign in again. Since #506 such a sign-out also empties the ЦУК and «Менеджмент» chats.

## Context (before the change)

- `AuthService.setToken` switched to the new token, then awaited two profile reads (language, skill
  improvement level) with no timeout, and only then answered `POST /auth/session`.
- The ui takes a new token only after that answer. A sleep in between left the ui on token A with the
  api on B; the next refresh C made the api remember B as the replaced token and forget A.
- Any 401 on the ui's current token ran `signOut()` (`lib/api.ts` → `stores/auth.ts`).
- The sign-out's `DELETE /auth/session` was guarded, so it got 401 for the same forgotten token, and
  the error was swallowed. `auth.current()` went on returning the user.
- `JWT expired` is a transient launch error of «Розклад»: three retries, then `offline`.
- Found on the way, in the code the fix relies on:
  - the verification is not always local. `getClaims` fetches the project's JWKS when its cache (10
    min) is stale, so it can hang or fail on the network too, and the controller answered 400 to that
    as to a refused token;
  - a refreshed token dropped the cached language until its read landed. Once the answer no longer
    waits for the read, launches would have met that gap.

## Decisions

1. **`POST /auth/session` answers right after the verification.** The two reads run in the background,
   independently. A read writes its value only if the session has the same user and token, and the
   setting is still what it was when the read began, so it cannot undo a choice made meanwhile.
   A refreshed token keeps the cached language, as it already kept the level.
2. **A late verification changes nothing either.** If a newer token or a sign-out took effect while a
   token was being verified, that token is not adopted. Otherwise a handoff cut by a sleep could put an
   old token back, or sign the api in again after a sign-out.
3. **A 401 on the current token hands the session over once more.** The ui asks the Supabase client
   for its session (`getSession()` refreshes an expired one), sends it to `POST /auth/session` with
   the ui's key, and repeats the request once. Only one such handoff runs at a time. It shares the
   request with an auth event that carries the same token.
4. **Only a refusal ends the session:** a 4xx to the handoff of the token that is still the session's.
   These end nothing, and the request fails with its own 401: an unreachable api, a 5xx, a refresh that
   failed for lack of network, a refused token the Supabase client has replaced meanwhile. For this the
   api now answers `503` instead of `400` when it could not ask the cloud to verify the token.
   No loop: a request makes one renewal at most, and `/auth/session` itself never starts one.
5. **`DELETE /auth/session` takes the same proofs as `POST`**: the current bearer, the desktop app's
   per-launch key, or a trusted dev-ui Origin. Without one it answers `403` (it was the guard's 401).
   - The open finding `1638ec00-d288-42fa-92c6-436a71f2ef84` (the key is visible in `ps` to another OS
     user) is neither closed nor made materially worse: whoever has the key can already give the api
     a session of their own through `POST`, and making it forget one is less.
6. **«Розклад» tells an expired token from a lost network at the end of the tries.** The retries stay:
   after a wake the ui may refresh the token between them. When they run out on `JWT expired`, the run
   fails as `not_signed_in` if the token expired more than 5 minutes ago (`TOKEN_REFRESH_GRACE_MS`),
   else as `offline`.
   - Why 5 minutes: auth-js refreshes 90 s before the expiry, looks every 30 s and waits 60 s after a
     failed refresh. A working window that has network needs under two minutes; 5 leaves a margin. The
     three retries take at least 8 minutes, so a run whose first try already met an expired token
     always passes the border.
   - The machine must have been awake for those 5 minutes (the wake gate knows). Right after a long
     sleep the token is hours old, yet the ui is about to refresh it; this matters when the catch-up
     window leaves no room for a retry.
   - A network error stays `offline` whatever the token's age. So does a session without a known expiry.
7. **Rejected: a longer `superseded` list.** It would accept old tokens longer than needed; decisions 1
   and 3 remove the cause.

## Changes

- `apps/api/src/auth/auth.service.ts` — `setToken`, `hydrate`, `verificationUnavailable`, the order of
  handoffs and sign-outs (`turns` / `settled`).
- `apps/api/src/auth/auth.controller.ts` — `DELETE` is `@Public()` and checks the proof itself; `503`.
- `apps/api/src/schedules/schedule.service.ts` — `TOKEN_REFRESH_GRACE_MS`, `signInLost`.
- `apps/ui/src/lib/api.ts` — the 401 handler answers whether to repeat the request;
  `clearAuthSession` sends the key; `ApiError.status`.
- `apps/ui/src/stores/auth.ts` — `handOver`, `renewHandoff`, `expire`.
- PostHog: event names and properties are unchanged. `session_expired` is now sent only after a refused
  handoff, so its count drops by the false sign-outs.

## Limits

- If the api is down when the ui signs out, it does not learn of it: it starts again with the saved
  session. Its scheduled runs then end as `not_signed_in` once the token expires.
- A run that meets a dead token still spends its retries (about 8 minutes) before it says so.

## Verification

- `apps/api`, `vitest run` on `auth.service`, `auth.guard`, `auth.session-handoff`, `schedules`,
  `skill-improvement`, `terminal`, `events-gateway`: 119 passed.
- `apps/ui`, `vitest run` on `auth-store`, `api-auth`, `telemetry`, `testing-store`,
  `runtime-messages`: 44 passed. `auth-store.spec.ts` runs the real store and `lib/api` against a fake
  local api, with the finding's sequence first: A, B whose answer is lost, C.
- With the five source files put back to the old code, 12 of the api tests and 11 of the ui tests fail.
- `tsc --noEmit` (`apps/api`) and `vue-tsc --noEmit` (`apps/ui`): clean.
- The built api (`node dist/main.js`, its own `HOME`, database and port) against a local stand-in for
  the cloud: real ES256 tokens, a JWKS, and a user read that never answers.

  | Request | Answer |
  |---|---|
  | `POST`, JWKS unreachable | 503 |
  | `POST`, expired token | 400 |
  | `POST` A, then B, then C, every profile read hanging | 201 each, within 10 ms |
  | `GET` with B / with A | 200 / 401 |
  | `DELETE` with A from a foreign origin, then `GET` with C | 403, then 200 |
  | `DELETE` with A from the dev ui's origin, then `GET` with C | 200, then 401 |

- **Not verified live:** a real sleep; a sign-in, a token refresh and a sign-out in the running app (no
  test account is configured).
- **Left to the owner after the release:** the number of `session_expired` in PostHog, and the share of
  401s with a long-expired token in Supabase's logs (the finding's figure: 136 of 202 GETs in a day).

## Documentation impact

- `kermanych/README.md`: who may end the api's session and what a 401 does (setup); the retries and
  the two reasons («Розклад» → «Limits»).
- `docs/analytics/tracking-plan.md`: where `session_expired` is sent.
- `2026-10-26-auth-session-handoff-proof.md` and `2026-12-14-defer-scheduled-runs-until-wake.md` point
  here.
