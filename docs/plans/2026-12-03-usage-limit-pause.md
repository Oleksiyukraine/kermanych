# Plan: «Пауза на ліміті»

Spec: [`docs/specs/2026-12-03-usage-limit-pause.md`](../specs/2026-12-03-usage-limit-pause.md).

## Steps

1. [x] **core contract** — `usage-limit.ts`, `paused_limit`, `Session.limitPause` / `limitResumes`,
   `LimitPauseSettings`, `message_end` fields, `ScheduleRunReason.usage_limit`, notice codes,
   analytics `outcomeOf`, barrel exports.
   Files: `packages/core/src/{usage-limit,types,i18n-codes,schedules,analytics,index}.ts`,
   `packages/core/test/usage-limit.spec.ts`.
   Verify: `pnpm --filter @kermanych/core build && pnpm --filter @kermanych/core test`.
2. [x] **api persistence + endpoints** — registry columns and settings table, account and
   sessions endpoints, cuk controller status map, preview seed row.
   Files: `apps/api/src/registry/registry.service.ts`, `apps/api/src/http/{account,sessions,cuk}.controller.ts`,
   `apps/api/src/preview/seed.ts`, `apps/api/test/seed.spec.ts`.
3. [x] **supervisor pause** — detection, pause branch, tick, continue/cancel, clocks, wake/exit/reaper,
   busy checks, schedule pause event.
   Files: `apps/api/src/supervisor/supervisor.service.ts`, `messages-to-transcript.ts`.
4. [x] **schedules, PR loop, native** — `schedule.service.ts`, `pr-loop.service.ts`,
   `native-hooks.ts` + its caller.
   Verify (2-4): `pnpm --filter @kermanych/api typecheck`; new `apps/api/test/supervisor.limit-pause.spec.ts`;
   the existing supervisor slot / minion / schedule specs.
5. [x] **cloud migration** — `supabase/migrations/20261203120000_task_status_paused_limit.sql`.
6. [x] **ui + remote** — status word/dot/panel/status line + actions, board lane, message mode,
   Settings switch, notices and schedule reason in uk/en, remote status word.
   Verify: `pnpm --filter @kermanych/ui typecheck`, the UI specs touching these files, the i18n
   completeness spec; a look at the status line in the kit gallery.
7. [x] **docs** — README section; spec Verification.

## Risks and order

- Core first: api, ui and remote compile against its built `dist/`.
- The migration must be pushed to the team's Supabase project before a build that writes
  `paused_limit` reaches other machines (README «Applying a migration»); until then the card push
  of that status is refused, retried with backoff, and the card shows the last status that landed.
