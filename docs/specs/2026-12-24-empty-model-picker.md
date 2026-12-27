# The model picker stays empty after omp becomes usable

## Goal

A teammate's Settings → «Запуск задач» → «Модель» offered only «за замовчуванням» and the stored
`claude-opus-5-5`. Make the list fill in once omp works, and say why it is empty until then.

## Context

- The pickers show the store's `models`, read from `GET /models`, which runs `omp models --json`.
  omp lists only providers it holds credentials for: signed out, it prints `{"models":[]}` and
  exits 0. The raw id in the screenshot (not «Claude Opus 5.5») is `KSelect`'s fallback for a value
  the options lack, so that window's catalog was empty.
- `loadModels()` ran once, in `connect()`, and swallowed failures. A window opened while omp was
  missing, signed out or slower than the 10 s limit kept an empty list until it was reloaded.
- `ModelsService` also cached an empty answer for 5 minutes, so even a reload could return it.
- `stores/omp-check.ts` notices when omp works again (every 5 minutes, on focus, on a click) and
  hid the «Потрібен вхід в omp» pill, but never re-read the catalog.

The teammate's omp turned out to be a very old version (reported by the operator). Its version
and what it answered to `omp models --json` were not recorded.

## Decisions

- The omp check re-reads the catalog when omp works and the window has no models. Rejected: a
  separate timer, a second poll of the same binary.
- The api caches only a catalog with models. Rejected: a short TTL for empty answers, because a
  check right after `omp login` could still get the old one. Reads stay bounded: concurrent ones
  share one process, and the UI asks only on connect, on a passed check or when the schedule form
  or the nail game opens.
- A line under the picker names the cause and offers «Перевірити ще раз». An unknown cause suggests
  `omp update`, then `omp models`; it does not claim a sign-out. An answer with no recognisable
  model that is not `{"models":[]}` counts as unknown too (`omp_catalog_unreadable`). Rejected: a minimum omp version
  check, because the first version that works is not known.

## Changes

- `apps/api/src/models/models.service.ts`: an empty catalog is not cached.
- `apps/ui/src/stores/orchestrator.ts`: `modelsLoading`; overlapping `loadModels()` calls share one
  request.
- `apps/ui/src/stores/omp-check.ts`: a passed check calls `loadModels()`; `recheck()` returns the
  check's promise.
- `apps/ui/src/components/ModelCatalogNote.vue`: the line, under the pickers in Settings, the task
  form, Синергія, the schedule form and the testing settings. These pickers spin while loading.
- The composer's model chip on a session has no line; its list fills in the same way.

## Verification

- `apps/api`: `tsc --noEmit`; `models.runtime.spec.ts`, `omp-models.spec.ts` — 15 passed.
- `apps/ui`: `vue-tsc --noEmit`; `omp-check-store.spec.ts` (new) and every spec that uses the
  orchestrator store — 26 files with `i18n-completeness`, 207 passed.
- Browser, preview mode, with an `omp` wrapper that answers `{"models":[]}` until a flag file
  exists: Settings showed the line and the pill. After the flag was set, «Перевірити ще раз»
  removed both without a page reload, and «Нова задача» listed the models. The task form showed the
  line too.
- Not verified: an old omp (if it answers with an empty list, the line suggests `omp login`, not an
  update); the packaged app; on screen, the final wording of the unknown-cause line and the line in
  Синергія, the schedule form and the testing settings.

## Documentation impact

`kermanych/README.md`, «Signed out»: why the model lists are empty and how they fill in.
