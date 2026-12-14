# «Знахідки»: vulnerabilities first, and a finding whose problem is already filed

- **Date:** 2026-12-14
- **Scope:** `packages/core` (similarity keys), `apps/ui` (board tab, inbox), `apps/api` (preview seed), README.
- **Builds on:** `docs/specs/2026-12-08-findings-inbox.md` (the inbox; this changes its decisions 1 and 2).

## Goal

A scheduled «Аналіз фічі проєкту» run (2026-12-11) filed this: on this machine 262 findings were
open, 33 of them vulnerabilities, the oldest from 18.10, including leaked keys. The inbox (#396)
did not speed up triage: in 2.5 days after it shipped the operator decided 3 findings. In the list a
vulnerability looked like a docs note (a plain `KTag`, newest first), the tab counted only the total,
and an open finding stayed open after its twin was filed (9130e418, twin 02b1e7c4 filed, the bug
fixed in 9c4aeb11).

Acceptance criteria kept by the operator (2026-12-14):

1. Open vulnerabilities come first in the inbox, in their own block, with a red kind mark.
2. The «Знахідки» tab shows the open vulnerabilities next to the total.
3. An open finding whose problem is already filed says so, so the operator can dismiss it.

Dropped by the operator: a reminder for a vulnerability not decided within a day (not in this
version), and filing several findings as one card.

## Decisions

1. **Blocks, not a sort by kind.** `groupFindings` (`lib/findings.ts`) splits the rows the filters
   left into open vulnerabilities and the rest, each in the list's own order (newest first). The
   block titles show only when both blocks have rows. The security kind tag is red in any state.
   Rejected: sorting bug before tech-debt and docs — the criterion asks only for vulnerabilities.

2. **«⚠ N» is read with one request.** The operator's choice. Sessions report only how many
   findings are open (`Session.openFindings`), so `BoardPage` reads `GET /findings?status=open` for
   the scope and counts `kind = security`: once the scope is known, and again whenever the open
   counts' signature moves — the signal the inbox already reloads on. No open findings, no read; a
   failed read shows no «⚠». Replaces decision 1's «no request» for this one number. Rejected: an
   `openSecurityFindings` field on `Session` (a core type and registry change for one label).

3. **The inbox reads every status once.** `GET /findings?status=all`; «Відкриті» / «Усі» filter on
   the client with kind, project and age. The filed rows are needed to find twins of open ones.
   Replaces decision 2's «the status is the request». A scope holds hundreds of rows.

4. **A twin is what `report_finding` would call a duplicate.** The operator's choice of threshold.
   `filedTwins` matches each open finding against the filed findings of its project by
   `findingKeysSimilarity` (the same rule as `findingSimilarity`, decision 4 of the inbox spec). The
   row head reads «схожу подано»; opened, it names the best match and where it went
   (`FindingState`) and suggests dismissing this one with the row's own «Відхилити». Filing a
   finding from the inbox marks the rest of its group at once, since the filed row stays in the
   list. On this machine's 543 findings (read-only copy): 36 open findings have a filed twin; the
   9130e418 / 02b1e7c4 pair scores 0.82, the 72b5bf58 / 5cae86da pair (both about
   company-settings) does not match. Rejected: dismissing a whole group in one click — a false
   match would bury a separate problem.

5. **Keys once per finding.** `findingSimilarity` re-derived both findings' words and files per
   pair: 222 ms for every open × filed pair of this machine. Core now exports `findingKeys` and
   `findingKeysSimilarity`; `findingSimilarity` is their composition, unchanged in result.

## Changes

- **Core** (`findings.ts`): `FindingKeys`, `findingKeys`, `findingKeysSimilarity`.
- **UI:** `lib/findings.ts` `groupFindings`, `filedTwins`; `FindingsInbox.vue` (blocks, red tag,
  one `all` read, twin hint and note); `BoardPage.vue` («⚠ N»); uk/en strings.
- **API:** `preview/seed.ts` — an open repeat of the board-filed pagination finding.
- **Docs:** README «Agent findings («Знахідки»)».

## Verification

- `packages/core`, `vitest run test/findings.spec.ts`: 15 passed (similarity unchanged).
- `apps/ui`, `vitest run test/findings.spec.ts test/i18n-completeness.spec.ts`: 31 passed — new
  `groupFindings` (order, empty blocks) and `filedTwins` (the real socket.io pair, project bound,
  dismissed rows are no twins).
- `apps/api`, `vitest run test/findings.spec.ts`: 15 passed. `vue-tsc --noEmit` in `apps/ui`: clean.
- Preview (fresh seeded DB): the tab read «Знахідки 4 · ⚠ 1»; the inbox showed «Відкриті вразливості
  · 1» in red above «Інші знахідки · 3»; the pagination repeat read «схожу подано» and, opened, «Схожу
  знахідку вже подано: «Пагінація губить останню сторінку при 20 рядках» на дошці: картка»;
  «Відхилити» turned the tab into «Знахідки 3 · ⚠ 1»; «Усі» listed the filed, Jira and dismissed
  rows without a new read.
