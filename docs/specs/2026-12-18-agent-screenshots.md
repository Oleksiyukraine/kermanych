# «Знімки агента»: screenshots in the conversation and in the pull request, not in git

- **Date:** 2026-12-18
- **Branch:** `feature/agent-screenshots-in-transcript-and-pr`
- **Source:** finding `3752534a` from the scheduled «Аналіз конкурентів» run.

## Goal

Agents check UI with screenshots all the time (1921 `browser_screenshot`/`device_screenshot`
calls since 1.11, in 209 sessions), but the operator never sees one: the transcript keeps
only the text of a tool result. To show a picture anyway, agents describe it in words or
commit a PNG into `docs/design/…/screens/`. In the client repository plat-front-end those
PNGs are 1441 files in the tree and 3308 blobs (378 MiB, 39 % of every blob) in the history.
None of the 432 agent PRs opened since 1.11 carries an image.

What changes for people:

1. A screenshot the agent takes shows in the conversation as a thumbnail under its tool row;
   a click opens it full size (← / → walk the row's other shots). Live and after a restart.
2. The agent marks some screenshots as evidence of the change (before/after, variant A/B)
   with `attach_evidence`. Kermanych adds them to the pull request through the Git host:
   GitHub's «Artifacts» tab, a comment with uploads on GitLab or Bitbucket. Nothing is
   committed.
3. `deep-analysis`, `design-spec` and `implement-from-design` show screenshots through the
   conversation and the PR. No skill saves a PNG into the repository any more.

## Context

- `joinResultText` (`apps/api/src/supervisor/transcript-reducer.ts`) keeps only the `text`
  blocks of a tool result, on the live stream (`reduceRpcEvents`) and on rehydration
  (`messagesToTranscript`). Images survive only in the operator's own messages (data URLs).
- The images are not lost: omp's `.jsonl` holds every image block the model received, and
  rehydration rebuilds the transcript from it on every wake. Nothing caches the transcript.
- `browser_screenshot`/`device_screenshot` (`browser/browser-mcp.service.ts`) answer an image
  block, or with `path` write a PNG under the worktree's `docs/`. The tester flow
  (`docs/qa/…`) and «Тестування» rely on `path`.
- The UI's `KImageThumb` + `viewImage` (lib/image-viewer.ts) + `KImageViewer` show images; the
  api accepts only a bearer header, so an image from the api is fetched as a Blob and shown
  through an object URL (KDocPreview's pattern).
- PR tools (`git-host/pr-tools.ts`) open and edit the PR through the `GitHost` adapters with the
  project's `GIT_TOKEN`; no adapter uploads files yet.
- GitHub «Pull request artifacts» (public preview since 2026-12-15, enabled per user in
  «Feature preview»): `POST /repositories/{repo_id}/pulls/{n}/artifacts/attachment-uploads`
  → `upload_token`; `POST https://uploads.github.com/user-attachments/assets?name=&content_type=&repository_id=&upload_token=`
  → asset `url`; `PUT /repos/{o}/{r}/pulls/{n}/artifacts/{name}` with `{type: "generic", body,
  commit_oid}` creates or updates the artifact (the `gh-pr-artifact` extension's client).
- GitLab: `POST /projects/:id/uploads` (multipart `file`) → `{ url, markdown }`, rendered in
  the project's notes. Bitbucket Cloud has no PR attachment API; repository `downloads`
  (`POST /repositories/{ws}/{slug}/downloads`, multipart `files`) serve a file at
  `https://bitbucket.org/{ws}/{slug}/downloads/{name}` to the repository's readers.
- A design folder's `screens/*.png` were the card images of «Задача →» on its README
  (`readDesignScreens`) and what `implement-from-design` compared with.

## Decisions

1. **A screenshot is a file in the session's folder, named by its content.**
   `~/.kermanych/shots/<sessionId>/<sha256[0..16]>.<png|jpg|webp|gif>` (the root follows
   `KERMANYCH_SKILLS_HOME` like the other per-machine folders). The same bytes get the same name
   on the live stream, on every rehydration and in the MCP server, so nothing has to map ids.
   Not git, not Supabase. *Rejected:* data URLs in the transcript (tens of megabytes per
   `transcript_reset` and in memory; the finding asked for links); Supabase storage (the finding
   asked for local files; a cloud copy of every check is not needed).
2. **Every image block of a tool result becomes a thumbnail**, not only the session browser's:
   a `read` of a PNG, a device screenshot, a native claude session's MCP screenshot. A tool row
   gains `images?: string[]` (shot names); `transcript_update` carries it. The reducer stays
   pure: it hands the bytes back (`Reduced.shots`, `Rehydrated.shots`) and the supervisor writes
   the files that are not on disk yet. Rehydration therefore also brings back the screenshots of
   sessions older than this change.
3. **The MCP server stores its own screenshots at capture** and answers, after the image, the
   line `Screenshot id: <name>`: the agent needs the id for `attach_evidence`, and a native
   session's transcript is read from its harness's file, which a claude history may not carry
   images in.
4. **`attach_evidence`** on the session's `kermanych` MCP server, listed with the PR tools:
   `{ shots: [{ shot, caption }], remove?: [shot] }`. The marks live in `evidence.json` beside the
   shots (max 20). With a pull request already open it publishes at once; otherwise
   `open_pull_request` publishes right after opening. The tool's own row shows the marked shots.
   Only the session's own repository's PR gets them.
5. **Publishing per host**, one document per PR, rewritten on every change:
   - GitHub: the artifact `Screenshots` (Markdown, one `### caption` + image each), associated
     with the PR's head commit; uploads reserved per file as the API requires.
   - GitLab: uploads, then one MR comment, edited in place afterwards.
   - Bitbucket: repository downloads named `kermanych-<shot>`, then one PR comment, edited in place.
   Uploaded URLs are remembered per PR in `evidence.json`, so a re-publish uploads only new shots.
6. **A failed publish is said, not retried behind the operator's back** (operator's choice): the
   tool result tells the agent why, and the transcript gets a warning notice
   (`evidence_failed`). For GitHub a refused artifact names the «Pull Request Artifacts» feature
   preview. The next `attach_evidence` or PR opening tries again. A success adds an info notice
   with the link (`evidence_published`). *Rejected:* a PR comment through the undocumented
   upload path without a reservation.
7. **No screenshot goes into git from a skill** (operator's choice). `design-spec` marks the
   final shot of every screen and state as evidence; the design PR carries them, and «Задача →»
   on the design README takes the design session's evidence as the card's images (plus a legacy
   folder's `screens/*.png`). `implement-from-design` reads the card's images and marks its own
   before/after shots. `deep-analysis` shows UI placements with a screenshot in the conversation.
   `browser_screenshot`/`device_screenshot` keep `path` for the tester flow and for a file the
   operator asked for; its description no longer suggests design screens. *Rejected:* keeping
   the final design set in git (cards keep working, but the repositories keep growing).
8. **The files go with the session**: `deleteSession` removes the folder, and the startup sweep
   removes folders whose session row is gone.
9. **The UI fetches a shot as a Blob** (`GET /sessions/:id/shots/:name`, bearer header) and caches
   its object URL per session and name (LRU of 200). Thumbnails sit under the tool row, visible
   without expanding it; a skeleton holds their place while they load, and a shot the api no
   longer has reads «знімок недоступний».

## Changes

- **core:** tool entry and `transcript_update` gain `images`; `tool_execution_end` content
  carries `data`/`mimeType`; `PR_TOOL_EVIDENCE`, `EVIDENCE_LIMIT`, `evidenceMarkdown` (`evidence.ts`);
  `openPrBlock` tells the agent to mark evidence before opening; notice codes `evidence_published`,
  `evidence_failed`; skills `deep-analysis`, `design-spec`, `implement-from-design` and the
  design line of the docs policy reworded.
- **api:** `shots/shot-store.ts` (names, files, evidence marks); reducer + `messagesToTranscript`
  collect image blocks; `claudeHistoryToOmp` keeps tool-result images; supervisor writes shots
  (live, rehydrate, subagents, native), patches `images`, deletes the folder; route
  `GET /sessions/:id/shots/:name` and `GET /sessions/:id/evidence`; startup sweep; MCP screenshot
  tools store and name the shot; `attach_evidence` in `git-host/pr-tools.ts`; `GitHost.publishEvidence`
  in the three adapters.
- **ui:** `KToolShots` under `KToolRow`; `lib/shot-urls.ts`; `applyTranscriptUpdate` copies
  `images`; `api.sessionShot` / `api.sessionEvidence`; «Задача →» on a design README takes the
  session's evidence; uk/en strings.
- **docs:** README (session browser tools, «Створити ПР», design folders).

## Verification

- Typecheck: `tsc --noEmit` (api) is clean. `vue-tsc --noEmit` (ui) reports only the four existing
  `@kermanych/api` resolution errors in `src-electron/`, which come from the api's build output
  missing in a fresh worktree.
- Unit (vitest, `--maxWorkers=4`), all green:
  - core: `evidence.spec` (new: Markdown, escaped captions, types), `agents`, `doc-policy`,
    `i18n-codes`, `skills`;
  - api: `transcript-parity` (one shot on both paths; duplicates and non-image types dropped;
    `attach_evidence` row images, omp and claude names), `supervisor.live-transcript` (a live shot
    is written and patched with `transcript_update.images`; a resume brings history shots back;
    `deleteSession` removes the folder), `browser-mcp` (screenshot tools store the shot and answer
    its id; `attach_evidence` marks before the PR, `open_pull_request` publishes, a re-publish passes
    uploaded URLs and the comment back, a refusal reaches the agent and the notice, bad ids refused),
    `git-host-evidence` (new: GitHub reservation → upload → artifact PUT on the head commit,
    404 → the feature-preview refusal; GitLab uploads and an edited/recreated note; Bitbucket
    downloads and a comment), `claude-history` (tool-result images kept), `startup-gc` (orphan shot
    folders swept, living ones kept), plus the callers' specs (`messages-to-transcript`,
    `supervisor.transcript`, `native-session`, `pr-loop`, the three adapter specs, `omp-services`,
    `base-sync`, `sessions.from-task`, `supervisor.docs-gate`, `supervisor.synergy`, `remote-feed`);
  - ui: `orchestrator-transcript` (`images` patched), `doc-task`, the i18n catalogue specs.
- Live, in the preview (real omp, `read` of a PNG): `tool_execution_end` carries the image block.
  The row got `images: ["8410c61c4b494944.png"]` and the file appeared in `~/.kermanych/shots/<id>/`.
  After the history was rehydrated into another session, both the rehydrated row (`h2`) and the new
  live row showed the thumbnail. A click opened the full-size viewer. `GET …/shots/:name` answered
  200 `image/png` and 404 for an unknown name, `..%2Fevidence.json` or a bad session id.
  Deleting the chat removed its shot folder.
- GitHub: with this repository's token, `GET /repos/Oleksiyukraine/kermanych/pulls/437/artifacts`
  answered 200 (the preview is on for that account).

Not verified:

- No live publish on any host. Creating an artifact, a note or a comment on a real PR is a visible
  side effect. The request shapes follow the `gh-pr-artifact` client and the hosts' API docs, and
  the fakes in `git-host-evidence.spec` check them. Whether the Bitbucket image links render for
  reviewers was not seen either.
- The session browser's own `browser_screenshot` and `device_screenshot` were not run live: the web
  preview has no desktop host and no device. The same image path was exercised through `read`,
  and the spec covers the MCP handler.
- A native claude session's thumbnails are covered by the spec only.

## Documentation impact

README: the session browser's screenshot tools, the PR tools (`attach_evidence`), design folders.
