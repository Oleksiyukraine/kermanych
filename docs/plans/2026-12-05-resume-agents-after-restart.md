# Plan: «Продовжити після перезапуску»

Spec: [`docs/specs/2026-12-05-resume-agents-after-restart.md`](../specs/2026-12-05-resume-agents-after-restart.md).

## Steps

1. [x] **core contract** — `restart-resume.ts` (`RESTART_RESUME_PROMPT`, `RESTART_RESUME_MAX`,
   `RestartHold`), `Session.turnOpenAt` / `restartResumes` / `restartHold`,
   `RestartResumeSettings`, `ScheduleRunReason.app_restart`, notice codes, barrel exports.
   Files: `packages/core/src/{restart-resume,types,i18n-codes,schedules,index}.ts`.
   Verify: `pnpm --filter @kermanych/core build && pnpm --filter @kermanych/core test`.
2. [x] **api persistence + endpoint** — registry columns `turn_open_at`, `restart_resumes`,
   `restart_hold`, `run_state` on `sessions`, `restarts` on `schedule_runs`, their targeted
   setters, the `restart_resume_settings` table; `GET` / `PUT /api/account/restart-resume`.
   Files: `apps/api/src/registry/registry.service.ts`, `apps/api/src/http/account.controller.ts`,
   `apps/api/test/account.controller.spec.ts`.
3. [x] **supervisor: the marker and the continue** — marker set when a turn starts and cleared
   when it ends; the cut turns collected once the api listens and parked ahead of the restored
   queue; the continue (`RESTART_RESUME_PROMPT`, counter, notice); the hold of a turn that is not
   continued; `doResume` rests a cut row at `stopped` with the notice; the reaper stops its child.
   Files: `apps/api/src/supervisor/supervisor.service.ts`.
4. [x] **supervisor: unattended runs** — the durable half of a «Посіпака» run and of a scheduled
   run's cap in `run_state` (`supervisor/run-state.ts`), rebuilt at start, clocks re-armed with
   what was left.
   Files: `apps/api/src/supervisor/{supervisor.service,run-state}.ts`.
5. [x] **schedules** — `recoverInterrupted` keeps a run whose session goes on, skips one a newer
   occurrence has overtaken (`app_restart`), reruns a one-shot run once, fails the rest.
   Files: `apps/api/src/schedules/schedule.service.ts`.
6. [x] **native sessions** — the marker written from the harness's status at quit and after a
   crash; the continue starts the harness with `--resume` and the prompt.
   Files: `apps/api/src/native/native-session.service.ts`, `supervisor.service.ts`.
   Verify (2–6): `pnpm --filter @kermanych/api typecheck`; new
   `apps/api/test/supervisor.restart-resume.spec.ts`; additions to `schedules.spec.ts` and
   `native-session.spec.ts`; the existing restart, resume, slots, minion, limit-pause, reap and
   native specs.
7. [x] **ui** — the switch in Settings → «ШІ-провайдер», the update banner's confirm text, the
   notices and the schedule reason in `uk` / `en`.
   Files: `apps/ui/src/pages/SettingsPage.vue`, `components/AppUpdateBanner.vue`, `lib/api.ts`,
   `lib/schedules.ts`, `i18n/{uk,en}/index.ts`.
   Verify: `pnpm --filter @kermanych/ui typecheck`, the i18n completeness, settings and schedules
   specs; the switch in the live preview (the banner needs the desktop app with a downloaded
   update and was only typechecked).
8. [x] **end to end** — a real omp child cut mid-turn by closing the api, continued by the next
   start on the same registry (a throwaway script, removed afterwards).
9. [x] **docs** — README («Processes and disk housekeeping», a «Restart» subsection, «Посіпака»,
   «Розклад», «Updates»); the spec's Changes and Verification.

## Risks and order

- Core first: api and ui compile against its built `dist/`.
- No cloud migration: a turn that is not continued rests at the existing `stopped`.
- The registry columns are additive; a row written by an older build has no marker, so the
  restart that installs this version continues nothing (spec, decision 2).
- The continue starts only once the api listens: a child spawned earlier gets no `kermanych` MCP
  server.
