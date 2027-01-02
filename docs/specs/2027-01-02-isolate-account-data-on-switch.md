# What one account typed or read does not reach the next one

- **Date:** 2027-01-02
- **Branch:** `feature/isolate-account-data-on-switch`
- **Source:** delegated by the session «Зроби загальний аналіз функціоналу.»; the findings `6cd1f8fa`
  (localStorage without a user), `0eda2cf2` (the `projects` store) and `7723bb49` (release notes).
  Continues [clear-chats-on-account-switch](./2026-12-31-clear-chats-on-account-switch.md) (#506).

## Goal

When one account signs out of the app window and another signs in, the new one does not see the
previous one's texts and data, and nothing the previous one started acts in its name. The previous
account finds its own texts again when it comes back.

## Context (before the change)

- Signing out does not reload the window: every Pinia store and module variable lives on.
- `lib/prompt-history.ts`, `lib/drafts.ts` and `lib/home-todo.ts` kept what was typed under one key for
  everyone; the first two read it once, when the module loaded.
- The stores that read the cloud kept their rows. A read that was in flight landed in whatever account
  was signed in by then, and a write after a long `await` went out under that account's JWT.
- The router leaves the layout for `/login` on a sign-out, so a component's own state goes with it. What
  outlives a sign-out is stores, module variables and storage: these are what the inventory covers.

## Inventory

Every store in `apps/ui/src/stores/`, the module state in `lib/` and `composables/`, and every
`localStorage` / `sessionStorage` key. «Machine» is data of the local api or this install: it belongs to
the machine, not to an account.

### Storage

| Key | Holds | Decision |
|---|---|---|
| `kermanych.promptHistory` | prompts sent from any composer | **fixed:** key per account |
| `kermanych.drafts` | unsent text of every form | **fixed:** key per account |
| `mgmt-todo:<ws>` | the Action List; goes into both assistants' context | **fixed:** key per account |
| `capacity:<ws>` | Team Capacity: hours per day and per person typed by a manager, people left out, range; goes into the Менеджмент assistant's context | **fixed:** key per account |
| `kermanych.browser.picks` (session) | picked elements with typed comments | **fixed:** key per account |
| `kermanych.workspace-tree`, `kermanych.workspace-order` | the sidebar's tree and order | already stamped with the user id; the copy in memory is fixed below |
| `kermanych.onboarding.*` | checklist progress | already per account |
| `kermanych.selection` | selected workspace, project, session, tab | left: the last place. A workspace the new account cannot see is dropped once its list is read |
| `kermanych.capture.session` | id of the session opened last | left: a machine session |
| `kermanych.lastRoute`, `kermanych.synergy.selected`, `kermanych.testing.selected`, `kermanych.board-view.<ws>`, `kermanych.agents.tab.<id>`, `kermanych.agents.openFile.<id>`, `kermanych.fileManager.open.<key>` | the last page, tab, item, open file | left: view |
| `kermanych.synergy.launch` | model and effort chosen last in «Синергія» | left: a preference, no text |
| `kermanych.jira-active.<ws>`, `kermanych.plane-active.<ws>`, `kermanych.tracker-source.<ws>`, `kermanych.{jira,linear,plane}.assignee.*` | which board and which filter | left: view |
| `mgmt-home:<ws>` | the Home tiles' layout | left: layout |
| panel sizes and folds, `kermanych.theme`, `locale`, `dock.*`, `statusLine.*`, `voice.*`, `assistant.*`, `analytics.period`, `fileView.*`, `diffView.*`, `terminal.*`, `fileManager.visible` / `side` / `width.*`, `nail-game.muted` / `opponents`, `file-picker.machine-dir`, `telemetry` | layout and preferences | left |
| `kermanych.sessions.seen`, `seenBaseline`, `kermanych.appUpdates`, `kermanych.lastSeenVersion` | which machine sessions were read, app updates | left: machine |
| the Supabase session, PostHog's own entries | the SDKs' state | left: both SDKs reset theirs on a sign-out |
| `kermanych.signInQuote` (session) | the quote on the sign-in screen | left |

### Stores

| Store | Outlived a sign-out | Decision |
|---|---|---|
| `projects` | workspaces, projects, members with roles, `loadSettled`, `listRead` | **fixed** |
| `release-notes` | notes, generations in flight, which then wrote as the new account | **fixed** |
| `drafts`, `prompt-history` (new), `home-todo`, `browser` (picks, comments) | typed text | **fixed:** read again for the new account |
| `jira`, `linear`, `plane` | boards, tickets, comments; a probe in flight was shared with the new account | **fixed** |
| `risks`, `passwords` | the register with its history; password titles and who holds access | **fixed** |
| `project-docs` | documentation links: a cloud list the new account never read again | **fixed**; open repository files stay (machine) |
| `release-slack` | the channel, the Slack account; a Slack sign-in finished after the switch was stored for the new account (the api keys it by user) | **fixed** |
| `nail-game` | leaderboards; a round could be saved as the new account's | **fixed** |
| `feedback` | kind, screenshots, log tail; a late «sent» cleared the new account's draft | **fixed** |
| `task-editor` | the open form with its text, files and callbacks | **fixed:** closes |
| `onboarding` | an open checklist or project wizard (its per-account progress already followed the user) | **fixed:** closes |
| `voice` | a running conversation: the microphone stays on and its words go to the agent | **fixed:** ends |
| `cuk-chat`, `management-chat` | — | done in #506 |
| `advice`, `schedules`, `testing`, `notification-center`, `omp-check`, `board`, `lounge` | — | already follow the user |
| `tracker`, `research`, `settings-dialog` | a pick or an id, no data; the settings modal closes with the layout | left |
| `orchestrator`, `decision-drafts`, `terminal`, `minion`, `remote`, `git-accounts`, `mcp-summary`, `pr-loop`, `stt-model`, `dictation`, `seen`, `app-update` | — | left: machine. An unanswered questionnaire's draft is kept by the api with its session |
| `activity`, `pending`, `assistant-overlay`, `transcript-update`, `management-actions` | counters, window state, pure functions | left |
| `auth` | — | it is the account |

There is no `findings` store: «Знахідки» are component state read from the local api.

Module state: `lib/confirm.ts` held an open question whose «yes» would have run the previous account's
action — **fixed:** the dialog answers «no» when it goes. `lib/doc-references.ts` is keyed by user;
`lib/shot-urls.ts`, `useDeviceStream` and `useResourcesConsent` hold machine data.

## Decisions

1. **The user id is part of the key,** `<key>.<user id>`, and `anon` without a user (`lib/account-storage.ts`).
   Nothing is deleted on a sign-out, which may also happen without the operator.
2. **Entries written under the plain keys go to the first account that signs in after the update** and
   the plain keys are removed. `stores/auth.ts` does it right before it sets `user`, for all keys and all
   workspaces at once. Doing it where each store first reads would hand them to whoever first opens that
   screen. If the account already has its own entry (an older build wrote the plain key again), its own
   stays and the plain one is dropped.
3. **The live copies follow `auth.user?.id`** with `watch(…, { flush: 'sync' })` in the store, as in
   `cuk-chat`. For that the drafts and the prompt history got stores (`stores/drafts.ts`,
   `stores/prompt-history.ts`); their `lib/` files keep the format and the pure functions, the split
   `home-todo` already has. A debounced write still pending is saved under the account that typed it.
4. **A form on screen changes its text together with the drafts,** so the previous account's words can be
   neither seen nor saved under the new one.
5. **Work in flight belongs to the account that started it.** Each store takes `forAccount()` (or the
   counter behind it) before the `await`; afterwards a foreign answer writes nothing into the store and
   shows no toast. A list read by the previous account does not prune the local registry either.
6. **`projects` starts as a fresh window does:** initial state, then the cache stamped with the new user's
   id. Another account sees the skeleton; the same user signing in again sees its cached tree at once.
7. **A refreshed token of the same user changes nothing:** the id is the same.

## Changes

- `apps/ui/src/lib/account-storage.ts` (new), `stores/drafts.ts` (new: the store, `useDraft`, `hasDraft`),
  `stores/prompt-history.ts` (new: `promptHistory`, `rememberPrompt`); components import these from `stores/`.
- `lib/{drafts,prompt-history,home-todo,browser-picks,capacity-prefs}.ts` take the user id.
- The stores marked **fixed** above, `stores/auth.ts`, `components/kit/KConfirmDialog.vue`.
- `stores/management-chat.ts`: one argument, for the capacity key.
- `jira` and `plane`: a feed is no longer started when its board was closed while it loaded; before, the
  subscription and the 30 s tick stayed on with no owner.

## Limits

- A request already sent when the account changed is carried out; only its answer is dropped.
- A sign-out the operator did not ask for also drops a release note being generated.
- What the plain keys hold may come from several people who shared the machine before the update: nothing
  in them says whose it is.

## Verification

- `vitest run --maxWorkers=4` on the 36 spec files of the changed stores and libraries and of their
  callers: 383 passed. New: `account-switch-typed.spec.ts` (12), `account-switch-cloud.spec.ts` (24),
  one case each in `auth-store.spec.ts` and `voice-store.spec.ts`. With the previous versions of the ten cloud stores
  22 of the 24 cases of `account-switch-cloud` fail; the other two are about a refreshed token and pass
  there too.
- `pnpm --filter @kermanych/ui typecheck`: clean.
- Live preview, with the switch simulated by setting `auth.user` in the running store: a ЦУК draft and an
  Action List item of the preview user were gone for another user id and back for the first one; only the
  first user's keys appeared in `localStorage`; the console had no errors.
- **Not verified live:** a real sign-out and sign-in with two accounts, and the cloud stores with real
  data. No test accounts are configured, and the preview has no cloud. This is covered by tests only.

## Documentation impact

`kermanych/README.md`: «Drafts», «Prompt history and word completion», the session browser's tray, the
voice conversation, release notes from the chat, Team Capacity and the Action List say what belongs to the
signed-in account and what a sign-out does to it.
`2026-11-14-persist-input-drafts.md` and `2026-12-14-composer-history-and-word-completion.md` point here
where they name the plain keys.
