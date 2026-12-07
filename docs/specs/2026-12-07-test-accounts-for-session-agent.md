# The session's agent signs in to the preview with the project's test accounts

- **Branch:** `feature/test-accounts-for-session-agent`
- **Scope:** `packages/core` (prompt section), `apps/api` (MCP tool listing, credential tools,
  system append), `apps/ui` i18n (testing settings lead), `kermanych/README.md`.

## Goal

Finding 38306752 (scheduled «Аналіз фічі проєкту», 07.12): from 08.11 to 06.12, in 27 of 100
agent sessions of «FE» and «Platinum OS - FE» — both with test accounts configured on this
machine — the agent either stopped its turn to ask the operator to sign in to the preview (56
messages, median wait ≈ 12 min, max 115 min, 4 sessions never verified) or skipped the live check
because of the sign-in («Облікових даних для входу я не маю»). The accounts reached only
«Тестувальник» and «Тестування» runs. Give them to the session's own agent, never the password.

Acceptance (from the finding):

- an agent session of a project with test accounts (and «Посіпака») sees their names, logins,
  notes and the sign-in page in its prompt, never a password;
- it has a sign-in tool, and the password reaches neither the transcript nor the tool result;
- with no accounts there is no tool, and the agent is told where the operator adds them.

## Context

- `browser-mcp.service.ts` listed `CREDENTIAL_TOOL_DEF` / `DEVICE_CREDENTIAL_TOOL_DEF` only for a
  tester (`isTesterSession`), and both calls refused any other session.
- `testerAccountsBlock` / `testerLoginPathLine` filled only the tester, scenario and exploratory
  prompts (`supervisor.service.ts` `runTester`, `runTestScenario`, `runTestExploration`).
- «Увійти як» (`docs/specs/2026-11-08-synergy-login-and-session-env.md`) signs in only on the
  operator's click; it lives in Electron (`browsers.ts` `signIn`) behind the renderer bridge.
- A non-tester session's page lives in the project's persistent partition
  `persist:kermanych-browser-<projectId>`, shared with the operator and the project's other
  sessions; a tester's lives in its own in-memory one.

## Decisions

1. **Reuse `browser_type_credential` (and `device_type_credential`), not a new
   `browser_sign_in(account)`.** The existing tool already resolves the value on the api side,
   masks it in errors and is covered by the tester's tests; the agent drives the form with the
   browser tools it already has. A `browser_sign_in` on «Увійти як»'s logic would need a new
   host method across the api → Electron bridge for no extra safety.
2. **Who gets it:** every session that has the surface — the session browser (agent and research
   chat sessions, «Посіпака» runs, which are agents) or, in a Mobile project, the device (agents
   only, as the device tools) — once the previewed project has at least one test account on this
   machine. A tester keeps getting it unconditionally (its prompt reports `blocked` without one).
   Discussion and review branches get no `kermanych` server, so nothing changes for them.
3. **Where the accounts are told:** a «Test accounts (this project)» section of the system
   append (`systemAppendOpts`), built by core `sessionAccountsAppend`, not the opening prompt: it
   survives resumes and `/compact`, and is read per spawn like the rest of the append. Accounts
   added while a session runs reach it on its next resume. The accounts are the previewed
   project's (`previewProject`), the same project the credential call resolves against.
4. **No accounts:** the tool is not listed, and the section says so and tells the agent to say in
   its reply that the operator can sign in with «Увійти як» (on a device: by hand) or add accounts
   in «Тестування» → «⚙ Налаштування тестування».
5. **The shared sign-in:** the section forbids signing out of a sign-in the agent did not make in
   this session and changing any account's password, e-mail or roles; when the signed-in user
   cannot do what the check needs, the agent says so instead. Rejected: an isolated partition for
   the agent — the operator would no longer see in «Браузер» what the agent sees, and «Увійти як»
   would stop helping the agent.
6. **Native sessions** get the tool through the same MCP listing but not the system append; a
   wrong or missing account name answers with the configured names.

## Changes

- `packages/core/src/tester.ts`: `sessionAccountsAppend(settings, "browser" | "device")`,
  exported from `index.ts`.
- `apps/api/src/browser/browser-mcp.service.ts`: `tools/list` lists the credential tools for a
  tester, or for a session whose previewed project has test accounts; `browser_type_credential`
  and `device_type_credential` no longer refuse non-tester sessions (an agent types into its own
  persistent partition / its own device).
- `apps/api/src/tester/tester-tools.ts`: the «no accounts» error names where they are added.
- `apps/api/src/supervisor/supervisor.service.ts`: `accountsAppend` adds the section to the
  system append of agent and chat spawns that have the `kermanych` server and the surface.
- `apps/ui/src/i18n/{uk,en}/index.ts`: the testing settings lead says agent and research sessions
  use the accounts too.
- `kermanych/README.md`: «The agent signs in itself» under Session browser, and the Settings
  paragraph of «Тестувальник».

## Verification

- `pnpm --filter '@kermanych/api^...' build`, then in `apps/api`: `npx tsc --noEmit` — exit 0.
- `apps/api`: `npx vitest run --maxWorkers=4 test/tester.spec.ts test/questionnaire.spec.ts
  test/management-runtime.spec.ts test/supervisor.chat.spec.ts test/supervisor.synergy.spec.ts
  test/supervisor.resume.spec.ts test/testing.spec.ts` — 88 passed; `test/browser-mcp.spec.ts
  test/minion.spec.ts test/sessions.from-task.spec.ts test/supervisor.docs-gate.spec.ts
  test/supervisor.branch.spec.ts` — 144 passed.
- `packages/core`: `npx vitest run test/tester.spec.ts` — 26 passed.
- New cases in `apps/api/test/tester.spec.ts` («an operator's session and the project's test
  accounts»): no accounts → no tool and the hint; with accounts → an agent and a chat get the tool
  and the section (logins, notes, sign-in page, the no-sign-out rule, no password), a discussion
  gets no section, the call types into `{ sessionId, projectId }` (no `ephemeral`) with no value in
  the answer or in a host error, and accounts removed mid-session refuse without a value; a Mobile
  agent gets `device_type_credential` and types on its own device.

Not verified: a real sign-in in the Electron session browser by a live agent (no desktop app run
here), the rendered testing settings page with the new lead text, and the finding's two-week
recount.

## Documentation impact

`kermanych/README.md` — Session browser («The agent signs in itself») and «Тестувальник» →
Settings.
