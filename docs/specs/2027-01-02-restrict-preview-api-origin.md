# A preview api accepts only its own page

- **Date:** 2027-01-02
- **Branch:** `feature/restrict-preview-api-origin`
- **Origin:** delegated by the session «Зроби загальний аналіз на наявність технічних проблем, пробл»;
  finding `f97af653-acf7-4122-9db1-e7d84344519d`.

## Goal

While a preview of the Kermanych repository runs, a web page open in the operator's browser must not
reach the operator's terminal and files through the preview api.

## Context

- With `KERMANYCH_PREVIEW=1` the REST guard and the handshakes of the default, `/terminal` and
  `/device` sockets admitted every request, and CORS was `*`. The process has a temporary database,
  but runs as the operator, with their environment and home directory.
- `PATCH /api/projects/:id` passed the raw body to `registry.patchProject`, which spreads it over the
  row. So `localRepoPath` could be set to `/` without `bindProject`'s check for a git repository, and a
  terminal of that project opened there. This held for the ordinary api too.
- The preview api kept everything but the database in the operator's `~/.kermanych`: its voice routes
  delete and download the real dictation model.

## Decisions

1. **The `Origin` header, not a secret.** A secret would have to be built into the bundle that the web
   service serves without sign-in. A browser sets `Origin` itself and a page cannot forge it. A local
   process can; it already runs as the operator, and is out of scope.
2. **The terminal and the rest stay available** in a preview: the team checks Kermanych itself there.
3. **No configured port: everything is refused,** with one line in the log at start.
4. **The 401 names the accepted `Origin`,** so an agent that calls the api with `curl` knows what to
   add. A socket answers `unauthorized`, as the ordinary api does.
5. **`updateProject` filters the body,** not the controller, so no other caller can pass a raw body
   through. `registry.patchProject` still takes `localRepoPath`, for `bindProject`.

## Changes

- `apps/api/src/auth/preview-origin.ts`: new; the accepted origins are `http://localhost:<port>` and
  `http://127.0.0.1:<port>`, the port from `KERMANYCH_PREVIEW_WEB_PORT`.
- `auth.guard.ts`, `ws/{events,terminal,device}.gateway.ts`: use it in a preview.
- `main.ts`: in a preview CORS allows the same two origins; the ordinary api keeps `*`.
- `supervisor.service.ts`: `ProjectPatch` and its table of fields; `projects.controller.ts` uses the type.
- `.kermanych/preview.json`: `KERMANYCH_PREVIEW_WEB_PORT` and
  `KERMANYCH_SKILLS_HOME=${PREVIEW_DIR}/home`, which moves everything of `~/.kermanych` but the
  database (that has `KERMANYCH_DB`).

`@Public()` routes are unchanged; each checks its own credential.

## Verification

- `vitest run --maxWorkers=4` over `auth.guard`, `events-gateway`, `terminal`, `supervisor.project` and
  `supervisor.docs-gate`: 54 tests pass. Typecheck of `api` and `ui`: clean.
- Live preview: «Агенти» renders with the seeded sessions, and the browser console has no `unauthorized`.
  - `GET /api/projects`: 401 without `Origin`, with `http://evil.example` and with `null`; 200 with
    `http://localhost:<web port>` and `http://127.0.0.1:<web port>`.
  - A preflight from `http://evil.example` gets no `Access-Control-Allow-Origin`.
  - The default, `/terminal` and `/device` sockets: connected with the preview's origin,
    `unauthorized` with another one and with none.
  - `PATCH` with `localRepoPath`, `id` and `color` changed the colour only.
  - The preview's `home` was created in its own directory.
- The built api started without `KERMANYCH_PREVIEW_WEB_PORT`: 401 to every request, one `[preview]` line.

Not verified: downloading and deleting a dictation model in a preview, and a device screen. If the web
dev server finds its port taken and moves to another one, its page is refused; Kermanych picks a free
port right before the start, so this needs a race.

## Documentation impact

`kermanych/README.md`: the preview api's rule beside the sign-in rules, and the example in «Live
preview». `2026-09-29-project-terminal.md` and `2026-11-03-session-browser-preview.md`: pointers here.
