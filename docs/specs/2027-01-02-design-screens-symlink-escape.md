# A design's screenshots: a symlink does not carry another file into a card

- **Date:** 2027-01-02
- **Branch:** `feature/block-design-screen-symlink-escape`
- **Origin:** delegated by the session «Зроби загальний аналіз функціоналу.»; finding
  `976648b4-2c88-4ab8-91d0-0144acd828bb`. Third of a family, after
  [documentation reads](./2026-12-31-docs-symlink-escape.md) and
  [a session's document](./2026-12-31-session-doc-symlink-escape.md).

## Goal

«Задача →» on a design's README attaches the PNGs of `docs/design/<topic>/screens/` to the card. A
committed `screens/01.png -> ../../../../.env` must not become an attachment.

## Context

- `savedScreens` (`apps/ui/src/lib/design-screens.ts`) picked the files by name, read each with
  `api.sessionRaw` and labelled the bytes `image/png`.
- `SupervisorService.sessionRaw` → `readFileBytes` checks only the text of the path and follows a
  symlink. «Файли» and «Зміни» preview files through the same route, where links are followed on purpose.
- One failed read rejected the whole set: the card lost the marked screenshots too.

## Decisions

1. **A route of its own,** `GET /sessions/:id/image?path=`, over `SupervisorService.sessionImage`. It
   refuses a file whose real path is outside the repository or whose real name is not an image
   (`isDocImagePath`), with the code `session_image_refused`. A link to another image of the repository
   is read. `sessionRaw` is unchanged.
2. **`isDocImagePath` is asked about the real file's extension,** not its whole name: it cuts a name at
   `#`, `?` and `:`, so an ordinary `issue#12: list.png` would have been refused.
3. **In a multi-repo session the limit is the repository,** not the session folder that holds all of
   them: the path's first segment names it, as for `sessionDoc`.
4. **The form names every saved PNG it goes without,** one line each with the reason, and keeps the rest.
   This covers any failed read (a link that leads nowhere, a file over the 4 MB limit), not only the
   refusal.
5. **The bytes are not inspected.** An ordinary file called `.png` with other content is what the
   repository itself holds; no file of the machine is added to it.

## Where else a repository file's content goes

Built from the callers of `readFileBytes`, `readFileContent`, `sessionRaw` and `sessionFile`, then from
the other `readFile` calls and git reads of the api that take a path inside a checkout.

| Place | Where the content goes | Conclusion |
| --- | --- | --- |
| `sessionImage` (new) | a card's images | checks the real path |
| `sessionDoc`: «Задача →», «Документ», `delegate_task` → `handDocuments` | a card; the executor's branch | checks the real path (#508) |
| `DocIndexService.walk` → `readDoc` | the cloud index | checks the real path (#501) |
| `docsFile`, `docsRaw` → `readDoc`, `readDocBytes` | the documentation viewer | checks the real path (#501) |
| `sessionRaw`, `sessionFile`: `KFileManager.vue`, `AgentsPage.vue` | the operator's screen | does not carry it out |
| `projectFile`, `projectRaw`: `KFileManager.vue` | the operator's screen | does not carry it out |
| `evaluateDocsGate` → `readFileContent` | nowhere: only the gate's verdict | does not carry it out |
| `fileDiff` → `untrackedDiff` | the operator's screen | does not carry it out |
| `changedFiles` → `addedLines` | a count of lines | does not carry it out |
| `baseDoc`, `sessionDoc` of a retired worktree, `projectWorktreeSetup`, `advice.service.ts`, `mcp.service.ts` → `showFile`, `filesAt` | a card (documents), settings and the setup advice on this machine | git gives a link's own text, not its target's |
| `diff`: «Ревізор» | the model | git gives a link's own text, for an untracked link too (`--no-index`, checked with git 2.54) |
| `PortGuideService.gather`: manifests, `.env*` | names and hosts to look for in a guide | does not carry out the file's content |
| `readMcpFile`, the preview's `readConfig`, `readWorktreeConfig` | settings, processes started on this machine; the parse error of an invalid `worktree.json` also went into the agent's prompt | not into a card, the cloud or a branch; the error is closed by [the same task](./2027-01-02-skill-and-config-symlink-escape.md) |
| `readSkillDir`: skill import | the editor; the cloud after «Зберегти» | left as it is: the operator picks the folder and sees the text before saving |
| `readRepoSkill` (a repository's `SKILL.md`), `readProjectSetupFiles` (`.kermanych/worktree.json`) | the agent's prompt, so the model provider | left open here; closed by [its own task](./2027-01-02-skill-and-config-symlink-escape.md) |
| `report_qa_result`'s `screenshot` | the card gets the path only | does not carry it out |
| `markedScreens` → `sessionShot`, pull request evidence → `readShot` | a card, the Git host | read from Kermanych's own store, not the repository |
| Jira and Plane `upload` | the tracker | files the operator attached to the conversation, not the repository |

## Changes

- `apps/api/src/supervisor/supervisor.service.ts`: `sessionImage`; `realRepoPath`, shared with
  `refuseNonDoc`. `apps/api/src/http/sessions.controller.ts`: the route.
- `packages/core/src/i18n-codes.ts` and both UI catalogues: `session_image_refused`; the catalogues'
  `taskEditor.imageSkipped`.
- `apps/ui/src/lib/design-screens.ts`, `lib/task-editor.ts`: images are loaded as `LoadedImages`
  (`files`, `skipped`); `SynergyPage.vue` and `useDocTaskRequest.ts` follow. `TaskEditor.vue`: the lines.
- `apps/api/test/session-image-symlink.spec.ts`, `apps/ui/test/design-screens.spec.ts`: new.

## Verification

- `session-image-symlink.spec.ts` (5 tests) uses a real repository with a worktree, the real services and
  the routes over HTTP: links out of the repository (also through a linked folder), to `.env` inside it,
  through another link, to another repository of the session; ordinary PNGs and a link to one; `raw`
  still gives the content of the same links. With the check taken out, the three tests that expect a
  refusal fail.
- `vitest run --maxWorkers=4` over it and `session-doc-symlink`, `docs-symlink`, `delegation`,
  `cross-repo`, `file-tree`: 75 tests pass. UI: `design-screens`, `doc-task`, `task-editor`, `images`,
  `board-task-images` and the three `i18n-*`: 101 pass. Core `i18n-codes`: 5 pass.
- Typecheck of `api` and `ui`: clean.
- A throwaway test mounted the real `TaskEditor.vue` in happy-dom with one image and one skipped file:
  the line «Зображення «01.png» не додано: справжній файл лежить поза репозиторієм або не є
  зображенням.», the other image's thumbnail and the README's text were all there.

Not verified: the form in a browser (the preview needs a signed-in user), the upload to a real cloud
project, and Windows. The check and the read are two steps, so a file replaced by a link between them
would still be followed. A card created before this change keeps the images it has.

## Documentation impact

`kermanych/README.md`, «From design to implementation»: what happens to a symlink in `screens/`.
`docs/specs/2026-12-31-session-doc-symlink-escape.md`: its open point now leads here.
