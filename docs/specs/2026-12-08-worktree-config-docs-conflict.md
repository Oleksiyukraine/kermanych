# The worktree setup card's instruction lets the branch carry its required documentation

- **Date:** 2026-12-08
- **Scope:** `apps/api` (`projectWorktreeConfigPrompt`, the setup card's description).
- **Builds on:** `docs/specs/2026-12-03-project-worktree-setup.md` (the setup card and its
  opening prompt), `docs/specs/2026-09-28-mandatory-documentation-design.md` (the gate).

## Goal

A finding filed from the `chore/worktree-setup` session of PR #395: the opening prompt of the
project's worktree setup card said «Commit only `.kermanych/worktree.json` on this branch, no
other file», while a project with the documentation policy on refuses to finish a branch that
changes the repository without a `docs/specs/YYYY-MM-DD-<topic>.md` task document. The agent
obeyed the first instruction (commit eeb07e42), Kermanych then refused to finish («Kermanych
cannot finish this session yet: the project requires documentation that this branch is
missing»), and the documentation took a second turn (commit 77e61a34).

Acceptance criteria:

1. The setup session's opening instruction does not forbid the files the project's
   documentation policy requires.
2. A worktree setup session can finish without an extra «missing documentation» turn.

## Context

- `kermanych/apps/api/src/worktree/worktree-prompt.ts` — `projectWorktreeConfigPrompt` built the
  instruction: «This session has one job: … for a pull request that carries nothing else» and
  «Commit only `.kermanych/worktree.json` on this branch, no other file».
- `kermanych/packages/core/src/doc-policy.ts` — `docsGateFailures` fails a non-empty change set
  without a task document (`task-spec`) and, for a code change without living docs, without a
  `## Documentation impact` section; the policy's rules reach every session through
  `docsPolicyAppend`.
- `kermanych/apps/api/src/supervisor/supervisor.service.ts` — the card's description said «PR —
  лише з цим файлом».

## Decisions

1. **Reword the instruction, keep the gate as it is.** The prompt now says to commit the file
   together with the documents the project's documentation policy requires for this change,
   if it has one, and no other file. The policy reaches the agent through the system-prompt
   append, so the prompt need not know the project's rules. *Rejected:* exempting setup
   sessions from the gate (a change to the policy's contract, and the finding's second option;
   a worktree setup is a change to the repository like any other).
2. **The card's description says the same** for the board, so the operator is not told the PR
   holds one file only.

## Changes

- `projectWorktreeConfigPrompt`: the «one job» line and the commit instruction allow the
  documentation the policy requires.
- `configureProjectWorktreeSetup`: the card's description says the PR carries the file and the
  documentation the project's policy requires.
- `docs/specs/2026-12-03-project-worktree-setup.md`: goal, decision 2 and the opening prompt's
  description amended accordingly.
- `kermanych/apps/api/test/project-worktree-setup.spec.ts`: a case that the instruction allows
  that documentation.

## Verification

- `npx vitest run test/project-worktree-setup.spec.ts --maxWorkers=4` (in `kermanych/apps/api`,
  after building the workspace dependencies): 8 passed. The new case fails with the old
  `worktree-prompt.ts` stashed and passes with the change.
- `npx tsc --noEmit` in `kermanych/apps/api`: exit 0.

Not verified: a live setup session finishing in one turn; the gate itself did not change.

## Documentation impact

`docs/specs/2026-12-03-project-worktree-setup.md` updated: the setup card's instruction now
allows the documentation the project's policy requires.
