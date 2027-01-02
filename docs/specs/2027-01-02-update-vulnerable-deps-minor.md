# Update vulnerable dependencies within their major versions

- **Date:** 2027-01-02
- **Branch:** `feature/update-vulnerable-deps-minor`
- **Finding:** `fe27ae35` (part one of it; the finding stays open)

## Goal

Move every package `pnpm audit` reports to a fixed version where one exists inside the major
version in use, and write down what is left. Major updates and an automatic audit are separate
tasks.

## Context

`pnpm audit`, pnpm 10.33.2, 2027-01-02, by severity (low / moderate / high / critical):

| Scope | Before | After |
|---|---|---|
| `pnpm audit --prod` | 10 / 31 / 46 / 2 | 2 / 6 / 10 / 0 |
| `pnpm audit` | 46 / 127 / 158 / 11 | 17 / 54 / 69 / 7 |

Three facts differ from the task text:

- `@modelcontextprotocol/sdk` and `zod` are not dependencies of `apps/api`: pnpm installs them as
  peers of `@anthropic-ai/claude-agent-sdk`. No source file imports them, so they stay undeclared.
- `@quasar/app-vite` 2.3.0 runs on `vite` 6, which moved 6.4.3 → 6.4.6. `vite` 5.4.21 is held by
  `vitest` 2, not by app-vite.
- `KERMANYCH_DB` and `KERMANYCH_SKILLS_HOME` do not isolate `pnpm dev:app` completely. Electron's
  `userData` (sign-in, window state, browser partitions) and the log folder are shared by all dev
  runs, and the operator runs Kermanych as a dev run. See «Verification» for the extra switches.

## Decisions

1. **Only the audited packages move.** `pnpm update --depth Infinity` also moved unrelated packages,
   so the lockfile was made with temporary overrides for the audited packages, removed afterwards,
   and `pnpm dedupe`. The remaining churn is what those packages pull in (`@vue/*`, `@babel/*`,
   `linkify-it`, `postcss`, `csstype`).
2. **Overrides only where the parent's range shuts the fix out**, each limited to that parent, in
   `pnpm-workspace.yaml`. They go away with NestJS 11 and a newer `electron-updater`.

   | Override | Why |
   |---|---|
   | `@nestjs/platform-express` → `multer`, `express`, `body-parser` | NestJS 10 pins exact versions |
   | `@nestjs/cli` → `glob`; `@angular-devkit/core` → `ajv`, `picomatch` | exact pins of the NestJS 10 CLI |
   | `electron-updater` → `semver` | allows `~7.7` only; the fix is 7.8.6 |

3. **`webpack` 5.97.1 stays** (two low advisories). `@nestjs/cli` pins it, `nest build` here compiles
   with `tsc` and never runs it, and the fixed version replaces a good part of its tree.
4. **Lower bounds** rise in `package.json` for the direct dependencies the task names: `electron`,
   `markdown-it`, `js-yaml`.

## Changes

| Package | Was | Now |
|---|---|---|
| `electron` | 43.4.0 | 43.10.1 |
| `markdown-it` / `linkify-it` | 14.3.0 / 5.0.2 | 14.5.0 / 5.0.5 |
| `engine.io` / `engine.io-client` / `socket.io-adapter` | 6.6.9 / 6.6.6 / 2.5.8 | 6.6.13 / 6.6.9 / 2.5.9 |
| `ws` | 8.21.2 | 8.23.4 |
| `js-yaml` | 4.3.1 | 4.4.1 |
| `multer` | 2.0.2 | 2.5.0 |
| `express` 4 | 4.22.1 | 4.22.3 |
| `body-parser` | 1.20.4, 2.3.0 | 1.20.9, 2.4.0 |
| `qs` | 6.14.2, 6.16.0 | 6.16.3, 6.17.2 |
| `proxy-addr` | 2.0.7 | 2.0.8 |
| `cross-spawn` | 7.0.6 | 7.1.2 |
| `fast-uri` | 3.1.5 | 3.1.9 |
| `@modelcontextprotocol/sdk` | 1.30.0 | 1.32.3 |
| `zod` | 4.5.4 | 4.6.7 |
| `hono` / `@hono/node-server` | 4.13.5 / 2.1.1 | 4.13.28 / 2.2.0 |
| `ip-address` | 10.7.0 | 10.7.8 |
| `nanoid` | 3.3.17 | 3.3.20 |
| `source-map-js` | 1.2.1 | 1.3.0 |
| `vue` and `@vue/*` (with `@vue/server-renderer`) | 3.5.41 | 3.5.49 |
| `quasar` | 2.24.0 | 2.37.0 |
| `semver` | 5.7.2, 6.3.1, 7.7.4, 7.8.5 | 5.7.3, 6.3.2, 7.8.6 |
| Build and test only: `vite` 6 | 6.4.3 | 6.4.6 |
| `undici` | 6.28.0, 7.29.0 | 6.29.2, 7.30.5 |
| `node-forge` | 1.4.0 | 1.7.0 |
| `tar` 7 | 7.5.22 | 7.5.24 |
| `glob` 10 | 10.4.5 | 10.5.0 |
| `brace-expansion` | 1.1.18, 2.1.4 | 1.1.22, 2.1.8 |
| `picomatch` 4 | 4.0.1 | removed, its user takes the newer 4.x already in the tree |
| `ajv` 8 | 8.12.0 | removed, its user takes 8.20.0 already in the tree |
| `compression` | 1.8.1 | 1.8.2 |
| `http-cache-semantics` | 4.2.0 | 4.3.0 |
| `@xmldom/xmldom` | 0.9.10 | 0.9.12 |
| `happy-dom` | 20.12.2 | 20.14.6 |
| `terser` | 5.49.2 | 5.51.4 |

## What is left (high and critical)

| Package | Severity | Reaches the app | Why it stays |
|---|---|---|---|
| `vue-i18n` 10, `@intlify/core-base`, `@intlify/shared` | high | yes | needs `vue-i18n` 11 |
| `tar` 6.2.1, `app-builder-lib`, `builder-util-runtime` 9.2.4 | critical, high | no, packaging | needs `electron-builder` 26 |
| `vitest` 2, `tinypool` 1, `vite` 5.4.21 | critical, high | no, tests | needs a newer `vitest` major (the fixes start at 3.2.6) |
| `@quasar/app-vite` 2.3.0, `@quasar/render-ssr-error`, `@quasar/ssl-certificate`, `serialize-javascript` 6, `html-minifier-terser` 7 | high | no, build | needs `@quasar/app-vite` 3; `html-minifier-terser` has no fixed version at all |
| `tar` 7.5.24 | high | no, `@electron/rebuild` → `node-gyp` | needs `tar` 8 |
| `extract-zip` 2.0.1 | high | no, `@electron/packager` | no fixed version |
| `happy-dom` 20 | high | no, tests | needs `happy-dom` 21 |
| `tmp` 0.0.33 | high | no, NestJS CLI | needs `tmp` 0.2, outside the range of NestJS 10's CLI |

## Verification

All on the final lockfile, macOS arm64, Node 24:

- `pnpm install --frozen-lockfile` and `pnpm -r build` pass; `typecheck` passes for `api`, `ui` and
  `remote`.
- Tests, one package at a time with 4 workers: `core` 851, `cloud` 251 (128 skipped), `remote` 40,
  `api` 2427 (4 skipped), `ui` 1739 passed; none failed.
- Native modules under Electron 43.10.1 (`ELECTRON_RUN_AS_NODE`): `better-sqlite3` ran a query,
  `node-pty` ran a command, `uiohook-napi` and `sherpa-onnx-node` loaded.
- The dev app reached the sign-in screen with its API started and no native-module error. It ran on a
  temporary database and home and, on top of the task's variables, with
  `--user-data-dir`, `--use-mock-keychain` and `CFFIXED_USER_HOME` (moves the log folder).
- `markdown-it` 14.3.0 and 14.5.0 gave the same HTML for the 45 markdown files under `kermanych/`,
  with `breaks` on and off. In the preview the real log block drew headings, a table, lists and code; «Агенти»
  and the «Нова задача» dialog work; the console has no errors. The seeded sessions have no log, so
  the block was fed a temporary sample in the kit gallery, since removed.
- The production tree the release packs (`pnpm deploy`, as in `quasar.config.ts`) holds the fixed
  versions, so the overrides reach the app.

Not verified: signing in, the terminal and dictation in a packaged build (`pnpm build:app`), and
Windows and Linux. `pnpm deploy --legacy` resolves ranges anew instead of reading the lockfile, so a
release can carry newer versions than the ones tested here; this was so before the change and is
reported as finding `08090712`.

## Documentation impact

None — no command, setting or behaviour changes. The overrides are explained next to them in
`kermanych/pnpm-workspace.yaml`.
