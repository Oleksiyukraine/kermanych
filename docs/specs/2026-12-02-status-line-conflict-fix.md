# «Виправити» on a conflict in the status line

## Goal

When the status line (`docs/specs/2026-11-25-status-line-pipeline.md`) shows a conflict, the
operator gets one button, «Виправити», that brings the branch back to mergeable.

## Context

The line shows a conflict in two cases:

- **Local conflict** — session status `conflict`: a turn ended mid-merge
  (`SupervisorService.checkTurnEnd`, `docs/specs/2026-10-14-create-pr-base-sync.md` decision 6).
  The pipeline marks «Агент» (no PR) or «Злиття» (PR) ✗. The line already offers «Розвʼязати»
  (`KStatusLine.vue:71`), which runs `resolveConflict`: it sends the «Вирішувач конфліктів»
  (`resolve-conflict`) agent the unmerged files and fails when there are none
  (`supervisor.service.ts:3234`).
- **PR conflict** — the PR loop reads GitHub's `mergeable_state: dirty` as
  `loop.mergeable === 'conflict'` and marks «Злиття» ✗ `конфлікт з <base>`
  (`lib/status-line.ts:212`), typically on `in_review` after the base moved. There is no button:
  the worktree is not mid-merge, so «Розвʼязати» would fail, and the only ways out are
  «Закоміти» in the finish sheet (its `baseSyncBlock` merges the base) or a hand merge.

`docs/specs/2026-10-14-create-pr-base-sync.md` decision 1 rejected watching open PRs for later
conflicts because it needed polling and a token; the PR loop
(`docs/specs/2026-11-23-pr-feedback-loop.md`) has since added both, so the PR conflict is now
visible and only lacks the action.

## Decisions

Settled with the operator one question at a time.

1. **«Виправити» uses the existing «Вирішувач конфліктів».** For a PR conflict the api starts the
   merge, the agent resolves it, the api pushes:
   1. `git fetch origin <base>` (`syncBase`: the session's base, else the project's default);
   2. `git merge --no-commit origin/<base>` in the session's worktree;
   3. unmerged files → `resolve-conflict` with them as `{{files}}`, exactly as «Розвʼязати» sends
      it today; the agent's instruction and workspace overrides are untouched;
   4. once a turn ends with no unmerged files, the api pushes the branch (`pushBranch`, the
      project's `GIT_TOKEN`); the loop re-reads the PR and «Злиття» clears.

   Rejected: the agent doing fetch / merge / push itself through an appended block — the agent's
   first line («A git merge is in progress…») would be false and `{{files}}` empty, so its text
   would have to change and saved overrides would drift. Rejected: reusing «Закоміти»
   (`commitChanges`) — its prompt is about committing pending work, the docs gate can refuse it.
   Rejected: a new agent with its own settings entry.
2. **One label for both cases.** «Розвʼязати» becomes «Виправити» (`statusLine.action.resolve`,
   `uk` / `en` «Fix»); same slot on the right of the line. The local case keeps its behaviour.
   Rejected: «Розвʼязати» for the local case and «Виправити» for the PR one.
3. **Uncommitted changes refuse.** Before merging, `hasUncommitted` on the worktree → nothing is
   touched, a toast says to run «Закоміти» in «Завершити сесію» first (it syncs the base and
   pushes). Rejected: handing the turn to `commitChanges` instead (two behaviours behind one
   button, the docs gate); `git stash` around the merge (a conflicting `stash pop` nobody
   resolves).
4. **A clean merge finishes without the agent.** If the merge has no conflicts (GitHub's state is
   stale, git merges what GitHub calls dirty, the base was merged locally but not pushed), the
   api commits it (`git commit --no-edit` with the Kermanych `Co-Authored-By` trailer; nothing to
   commit → nothing) and pushes. The transcript gets an info notice «Базу `<base>` злито без
   конфліктів, гілку запушено». No checks run; CI on the PR does that. Rejected: sending the
   agent an empty file list; doing nothing and leaving the PR conflicted.
5. **The push waits for the merge across turns.** «Виправити» on a PR conflict arms a per-session
   `pushAfterMerge` flag (like `prRequested`). At every turn end (`checkTurnEnd`, managed and
   native) the flag, with no unmerged files and no `MERGE_HEAD` pending, triggers the push and is
   cleared. A turn that stops mid-merge (the agent asks the operator) leaves it armed and the
   session at `conflict`; the next turn that completes the merge — an answer, or «Виправити»
   again — pushes. An aborted merge (no `MERGE_HEAD`, nothing merged) clears it without a push.
   Rejected: pushing only in the same turn and leaving the rest to «Закоміти».
6. **A failed push says so.** A warn notice in the transcript with git's text («Не вдалося
   запушити `<branch>`: … Натисни «Виправити» ще раз або «Закоміти» у вікні «Завершити
   сесію»») and a toast; the flag is cleared. GitHub still reports the conflict, so the button
   stays; pressing it again takes decision 4's path (the merge is committed) and only pushes.
   Rejected: handing the push to the agent; a toast only.
7. **Native sessions take the same path.** The resolve prompt is pasted (`conflict` and
   `in_review` are in `PASTE_OK`), native turn ends already run `checkTurnEnd`
   (`supervisor.service.ts:517`), and the flag lives in the supervisor. Notices are not written
   into a native transcript (base-sync decision 9): there the outcome is a toast only.
   Rejected: hiding the button for native sessions.
8. **No checks added to the agent's turn.** The `resolve-conflict` instruction stays «Do only
   this»; CI on the pushed PR checks the result and the loop hands a failure to the agent.
   Rejected: a Kermanych block asking for typecheck / tests after the resolution.

### Defaults (not asked; stated here so they can be corrected)

- **When the button shows.** Local: `session.status === 'conflict'` (as today). PR:
  `loop.mergeable === 'conflict'`, the PR open, the session not at `conflict`. One button either
  way. Disabled while the session is busy (`ACTIVE_STATUSES`) with the loop's «зачекай кінця
  ходу» tip, and while another action on it settles (`blocked`). Not in the compact card or the
  folded bars (they have no actions, decision 7 of the pipeline spec).
- **Endpoint.** A new `POST /sessions/:id/fix-pr-conflict` → `SupervisorService.fixPrConflict`;
  `POST /sessions/:id/resolve` keeps the local case. The page picks by status. Refusals
  (uncommitted changes, busy, no base, fetch failed, not an agent session) come back as errors
  with their text, shown as a toast through `useAsyncAction`.
- **The fetch carries the project's token.** `fetchBranch` gains an optional token and uses
  `credentialEnv` as `pushBranch` does, so an HTTPS project whose machine has no credentials can
  still fetch the base. A failed fetch refuses: merging a stale `origin/<base>` would not clear
  GitHub's conflict. `origin` without `<base>` refuses too.
- **Loop bookkeeping.** «Виправити» is the operator's act: the round counter resets
  (`operatorPrompt$`, as for any Kermanych prompt) and the loop is kicked after the push.
- **In-place sessions** (no worktree) merge in the project folder, as «Розвʼязати» already does.
- **Spinner.** The page's `resolveAction` (`pendingWhile`) spins until the status moves (local)
  or the turn starts / the push ends (PR).

## Changes

- `apps/api/src/supervisor/supervisor.service.ts` — `fixPrConflict(id)`; `pushAfterMerge` on the
  live entry / a supervisor set for native; the push and notices in `checkTurnEnd`.
- `apps/api/src/worktree/worktree.service.ts` — `mergeNoCommit(dir, ref)`, `commitMerge(dir)`,
  `mergeInProgress(dir)`; `fetchBranch` takes an optional token.
- `apps/api/src/http/sessions.controller.ts` — `POST :id/fix-pr-conflict`.
- `apps/ui/src/lib/api.ts`, `stores/orchestrator.ts` — `fixPrConflict`.
- `apps/ui/src/components/kit/KStatusLine.vue` — the button for the PR case, one label.
- `apps/ui/src/pages/AgentsPage.vue` — `onLineResolve` picks local or PR.
- i18n `uk` / `en`: `statusLine.action.resolve` → «Виправити» / «Fix»; toasts and notices;
  `agent-about.ts` `resolve-conflict.when` / `ends` name the status-line button and the push.
- `kermanych/README.md` — «Status line» paragraph: the conflict button.
- Tests: `apps/api` supervisor spec for `fixPrConflict` (uncommitted refuse, clean merge pushes,
  conflict sends the agent and pushes at the turn end, push across turns, failed push notice);
  `apps/ui/test` for the button's visibility.

## Verification

To be filled in after implementation.

## Documentation impact

`kermanych/README.md` «Status line»; the «Вирішувач конфліктів» card in «ШІ-команда → Агенти»
(`agent-about.ts`).
