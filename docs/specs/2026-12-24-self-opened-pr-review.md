# A pull request the agent opens by itself goes through «Перевірка перед ПР»

## Goal

Finding `12cf2f28`. «Перевірка перед ПР» covers «усі ПР керованих сесій»
(`docs/specs/2026-12-22-agent-team-workflow.md`, decision 3), but it ran only from «Створити ПР» and
a «Посіпака» run's `ready`. An agent whose card says «ПР у dev» called `open_pull_request` in its
first turn, and the PR opened with no review, no `## Review`, no QA checklist, no base sync, no size
warning and no documentation gate. In the first day 8 of 20 PRs went that way, and nothing in the UI
said so.

The two fs-back-end findings of the same report (`efb4e799`, `2404c5ce`) belong to another
repository and are not part of this task.

## Context

- `open_pull_request` (`apps/api/src/git-host/pr-tools.ts`) asked the host for a PR as soon as the
  branch was on `origin`.
- `createPullRequest` (`supervisor.service.ts`) holds the whole way: the documentation gate, the
  check, then the PR turn (`openPullRequest`).
- `Live.prRequested` cannot tell the PR turn from any other: it is set after the send, and it goes
  with the child.

## Decisions

1. **An early call is a request for «Створити ПР».** The tool opens nothing and answers, not as an
   error, that the agent should end its turn; the end of that turn runs `createPullRequest`.
   Rejected: running the check inside the tool call (4–9 minutes of a blocked turn, and the agent
   could not answer the findings); only telling the agent to stop (the operator would still have to
   notice and press the button).
2. **The gate sits right before the host request**, after the lookup of an already open PR: that one
   is still returned and recorded, as before.
3. **What passes the gate:** the PR turn; a session that already has a PR; a branch `checkDue` finds
   nothing to do for (switch off, documents only, native session, changes already checked); a branch
   git cannot read (the check never holds a PR back). A scheduled run passes too: it is told never to
   open a PR, and it is retired with its turn, so nothing could follow the request.
4. **The PR turn is marked before its message is sent** (`prTurns`), so the tool cannot answer «not
   yet» inside it: no loop. The base merge of that turn changes the diff, so the check's fingerprint
   cannot serve as the mark. It lasts until the session settles on review, or is stopped or
   restarted: a PR turn interrupted by a question still opens its PR. Changed 2026-12-26: from the
   operator's first message after that turn was sent the mark holds until the branch gets commits of
   its own (a base merge is not one), so an answer opens the PR and new work goes through the check
   (`docs/specs/2026-12-26-minor-review-findings.md`, decision 10). One mark covers every
   repository of the session. A minion run's phase `pr` counts as the mark, also after a restart.
5. **Missing documentation gets one turn**, as in a minion run: nobody pressed a button, so a refusal
   alone would leave the work lying. If the gate still fails, the operator is told why (decision 11).
6. **The operator's message, ■ or «Зупинити перевірку» on their own ⚖ drops the request**, like
   decision 21 of the check's spec. The tool's answer tells the agent to call it again when the
   operator's ask is done. Any PR turn serves the request, also one the operator started, so its
   end never starts a second.
7. **While a check or a documentation turn already leads to the PR**, the tool only says so. During
   the operator's own ⚖ the request is kept, and the PR follows that check.
8. **A minion run that asks with no verdict counts as `ready`.** Its own verdict wins when it gave
   one.
9. **A PR recorded with no check before it** gets a check row `failed` with the reason
   `pr_unchecked`: the stage is ✗ and says why. No new state and no migration. «Аналітика» counts it
   under «не відбулося». Rejected: deriving it in the UI from «PR and no check», which also matches
   a switched-off check and a branch of documents.
10. **«Запустити Ревізора»** in the stage's details, for any check that did not happen while a PR is
    open. It is the same ⚖.
11. **A request that could not be served is announced.** The end of the agent's turn was not
    (`prPending`), and the session is already `done`, so no status transition tells the operator.
    The event `pr_ask_failed` does: a Dock bounce, a native notification, a toast with the reason
    and a push to «Пульт». Rejected: deriving it from `prPending` going away, which also happens
    when the request is served or the operator drops it.

Known limits:

- The request and the mark live in memory. After a restart in the middle, the continued agent calls
  the tool again and is checked again (an unchanged branch reuses its check); if it does not call,
  the operator presses «Створити ПР».
- PRs opened before this change get no `pr_unchecked` row: ⚖ in the session menu reviews them.
- A PR opened past the tool (`gh pr create`) is not recorded on the session by itself, so the stage
  cannot name it until Kermanych learns of that PR.

## Changes

- **core:** `reviewFirstText` (the tool's answer), reason `pr_unchecked`, `Session.prPending`
  (live-only), notice codes `check_pr_asked`, `check_pr_ask_failed`, `check_pr_unchecked`;
  `awaitsOperator` is false while a request is pending; the server event `pr_ask_failed`.
- **api:** `PrToolsPort.prGate`, called by `open_pull_request`; in the supervisor `prGate`,
  `openAskedPr`, `markUnchecked`, the sets `prAsked` and `prTurns`; the minion's `work` turn end.
  «Пульт» pushes on `pr_ask_failed`. The preview seed has a session with an unchecked PR.
- **ui:** «Запустити Ревізора» in `KReviewCheckPanel`; no «ваш хід» for a turn Kermanych follows
  with the check, and the announcement of `pr_ask_failed`; texts in uk and en, the pages of
  «Ревізор» and «Провізор».
- **Tests:** `review-check.spec.ts` (first turn, the findings turn, the PR turn after a pass, a
  failed reviewer and a skip, the three cases that open at once, several repositories, ■ and a
  message, ⚖ in flight and stopped, the operator's own «Створити ПР» over a request, missing
  documentation, an unchecked PR), `minion.spec.ts`, `browser-mcp.spec.ts`, `attention.spec.ts`,
  `remote-service.spec.ts` and `pr-ask-failed.spec.ts` (the announcement).

## Verification

Run on 2026-12-24, macOS.

- **Types:** `tsc --noEmit` in `packages/core` and `apps/api`, `vue-tsc --noEmit` in `apps/ui`: clean.
- **Tests** (`vitest run --maxWorkers=4`): the 72 api test files that touch the supervisor, the PR
  tools or the seed, 900 tests: 899 passed, and `seed.spec.ts` failed on its count of seeded
  sessions, which this change raises to 21. With the count updated it passes together with
  `review-check` and `minion` (74 tests). Also passed: the status line, attention and i18n tests of
  the ui (333), the core files that cover the changed code (62), the remote list (8).
- **After «Ревізор»'s findings** (decisions 6 and 11): types of `apps/api`, `apps/ui` and
  `apps/remote` clean; the 95 api test files that touch the supervisor, «Пульт», the PR tools or the
  seed (1196 tests) and 7 ui files around the session store and attention (56 tests) pass. The new
  announcement was not seen in a running app: the tests drive the store and a fake push service.
- **Live preview:** the seeded session with an unchecked PR shows ✗ «Перевірка», the reason and
  «Запустити Ревізора». The button calls `POST /sessions/:id/review`; the demo session has no
  directory on disk, so the reviewer could not start, and the panel and a toast said so.
- **Not verified:** a real agent calling the tool against a real Git host. The model's reaction to
  the tool's answer (that it ends its turn and does not try `gh`) is therefore not observed; the
  tests drive a fake runtime and a fake host.

## Documentation impact

- `kermanych/README.md`: «Review before the PR» (a PR the agent opens by itself, the stage) and the
  «Посіпака» verdict `ready`.
- `docs/specs/2026-12-22-agent-team-workflow.md`: decision 3 points here.
- The «Ревізор» and «Провізор» pages in «ШІ-команда → Агенти» (`agent-about`, uk and en).
