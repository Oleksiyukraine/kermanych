# «Розклад»: задачі воркспейсу

## Goal

Запит оператора (2026-12-21): задачі за розкладом створюються тільки для проєкту, а задачу «на
загал для воркспейсу» створити не можна. Треба, щоб задача без проєкту могла належати воркспейсу.

## Context

- Задача за розкладом (`packages/core/src/schedules.ts`, `ScheduledTask`) має лише необов'язковий
  `projectId`. Без нього — нагадування чи разовий запуск агента в `~/.kermanych/schedules/<id>/`
  без репозиторію, з вебпошуком (`docs/specs/2026-11-06-scheduled-tasks.md`, рішення 9).
- «Розклад» у ЦТ фільтрується вибраним воркспейсом
  (`docs/specs/2026-11-18-schedule-by-workspace.md`): задачі його проєктів плюс усі задачі без
  проєкту, бо ті «не належать жодному воркспейсу».
- Лента «Центру сповіщень» так само показує слипи без проєкту в кожному скоупі
  (`apps/ui/src/lib/notification-feed.ts`, `feedInScope`).
- Сесії вже бачать решту репозиторіїв воркспейсу через read-only копії
  (`docs/specs/2026-12-05-multi-repo-tasks.md`, рішення 10–12; `SupervisorService.readCopies`,
  `WorktreeService.readCopy`).

## Decisions

Погоджено з оператором 2026-12-22 (форма рішень; усі три — рекомендовані варіанти).

1. **Задача агента воркспейсу — разовий запуск із копіями репозиторіїв.** Як задача без проєкту:
   без сесії, без картки, без слота, результат у слипі. Додатково дитина omp отримує `--add-dir` на
   read-only копію кожного прив'язаного на цій машині репозиторію воркспейсу (на свіжому
   `origin/<default>`), абзац зі шляхами в стартовому промпті і навички бібліотеки воркспейсу.
   Інструменти ті самі (`read`, `grep`, `glob`, `web_search`): код читає, команд не запускає.
   - Відхилено: сесія на всі репозиторії (прихована картка на кілька репозиторіїв і N worktree на
     кожен запуск, картці потрібен «основний» проєкт); лише належність без доступу до коду.
2. **Нагадування теж може належати воркспейсу.** Тоді його видно в «Розкладі» і в ленті лише цього
   воркспейсу. Без воркспейсу — особисте, як було.
3. **ЦУК вирішує за змістом.** Прохання про роботу воркспейсу (його проєкти, код, команда, клієнт)
   іде у вибраний (або названий) воркспейс; особисте й загальне («вітаміни», «новини AI») лишається
   особистим. Пряме «для воркспейсу X» / «особисте» важить більше.
   - Відхилено: завжди вибраний воркспейс (особисті нагадування зникали б з інших воркспейсів);
     лише на пряме прохання.
4. **Проєкт або воркспейс, не обидва.** Задача проєкту й так належить його воркспейсу. Чернетка чи
   зміна з обома відхиляється кодом `schedule_project_and_workspace`. Зміна, що називає одне,
   скидає інше; `workspaceId: null` (у ЦУК — `"workspace": null`) робить задачу особистою.
5. **Існування воркспейсу api не перевіряє.** Локальний реєстр знає воркспейси лише через проєкти,
   а порожній воркспейс — законний власник задачі. Назву в id перетворює ЦУК-виконавець за хмарним
   списком воркспейсів (`cuk.result.workspaceMissing`, якщо такого немає). Запуск задачі
   воркспейсу без жодного прив'язаного репозиторію йде без копій.

## Changes

- **core**
  - `schedules.ts`: `workspaceId?` у `ScheduledTask`, `ScheduleDraft`, `ScheduleSlip`;
    `workspaceId?: string | null` у `SchedulePatch`; перевірка в `validateScheduleDraft` /
    `validateSchedulePatch`; `scheduleProjectAndWorkspace()`.
  - `cuk-actions.ts`: `workspace` у `schedule.create` (назва) і `schedule.update` (назва або
    `null`); `CukScheduleRow.workspace`.
  - `i18n-codes.ts`: `schedule_project_and_workspace`.
- **api**
  - Реєстр: колонки `schedules.workspace_id`, `schedule_slips.workspace_id` (адитивна міграція).
  - `schedule.service.ts`: створення/зміна з `workspaceId` (рішення 4); навички задачі воркспейсу
    резолвляться в скоупі воркспейсу; разовий запуск задачі воркспейсу отримує `addDirs` і блок
    `workspaceReposBlock`; слип несе `workspaceId` задачі.
  - `supervisor.service.ts`: `workspaceReadCopies(workspaceId)` — спільний код з `readCopies`.
  - `schedule-prompt.ts`: `workspaceReposBlock`, параметр `reposBlock` у `scheduledRunPrompt`.
  - `cuk-prompt.ts`: поле `workspace`, правило вибору за змістом, приклад; рядок контексту
    називає власника задачі: «проєкт X» / «воркспейс X» / «особиста».
- **ui**
  - `lib/schedules.ts`: `tasksInWorkspace(tasks, { workspaceId, projectIds })` — задачі воркспейсу
    лише в ньому; «Скасувати» повертає і проєкт, і воркспейс.
  - `lib/notification-feed.ts` / `stores/notification-center.ts`: слип задачі воркспейсу видно
    лише в скоупі цього воркспейсу; «Переглянути» вмикає «Усі», якщо скоуп його ховає.
  - `stores/cuk-chat.ts`, `lib/cuk-digest.ts`: назва воркспейсу → id, рядок контексту.
  - `ScheduleRow.vue`, `ScheduleTaskView.vue`, `ScheduleSlipView.vue`, `CukActionCard.vue`:
    «Воркспейс» замість «Проєкт» для задачі воркспейсу.
  - i18n `uk` / `en`: `cuk.card.workspace`, `cuk.schedule.workspaceOf`, код відмови, оновлений
    `cuk.schedule.emptyWorkspace`.

## Verification

- `packages/core`: `vitest run test/schedules.spec.ts test/cuk-actions.spec.ts
  test/i18n-codes.spec.ts` — 98 passed. Нові кейси: чернетка й зміна з проєктом і воркспейсом
  відхиляються, нагадування з воркспейсом приймається, `workspace: null` у `schedule.update`.
- `apps/api`: `vitest run test/schedules.spec.ts test/registry.schedules.spec.ts
  test/cuk-chat.spec.ts test/cuk-controller.spec.ts` — 82 passed; `test/sessions.from-task.spec.ts`
  (read-only копії сесій після рефакторингу) — 48 passed. Нові кейси: разовий запуск задачі
  воркспейсу отримує `addDirs` на копії лише прив'язаних репозиторіїв свого воркспейсу, абзац
  зі шляхами, навички в скоупі воркспейсу, а слип несе `workspaceId` і зберігається з ним; задача
  без воркспейсу копій не отримує; перехід між проєктом і воркспейсом скидає інше поле; контролер
  відповідає 400 `schedule_project_and_workspace`; рядок контексту ЦУК — «особиста» /
  «воркспейс Студія». `tsc --noEmit` — exit 0; `nest build` — exit 0.
- `apps/ui`: `vitest run test/schedules.spec.ts test/i18n-completeness.spec.ts
  test/notification-center.spec.ts test/i18n-coded.spec.ts test/i18n-compile.spec.ts` — усі
  пройшли (фільтр «Розкладу», скоуп ленти, «Скасувати» для переносу між проєктом і воркспейсом,
  рядки контексту ЦУК). `vue-tsc --noEmit` — exit 0.
- Живе прев'ю (власна база прев'ю): через `POST /api/schedules` створено задачу агента й
  нагадування воркспейсу `w-studio`, задачу агента `w-other` і особисте нагадування; чернетка з
  проєктом і воркспейсом отримала 400 `schedule_project_and_workspace`. Хмари в прев'ю немає, тому
  воркспейси підставлено в `projects.workspaces` і `orchestrator.selectedWorkspaceId` зі сторінки.
  У «Студії» «Розклад» показав «Демо клієнту», «Вітаміни», «Огляд воркспейсу» з
  «воркспейс Студія · наступне: …»; задача відкрилась із рядком «Воркспейс: Студія» без рядка
  «Проєкт». В «Іншій» — лише «Чужий огляд» і «Вітаміни».
- **Не перевірено:** справжній запуск omp із `--add-dir` на копіях (покрито тестом із фейковим
  runtime); вибір воркспейсу моделлю ЦУК за змістом (це інструкція в промпті, живу модель не
  запускав); картка ЦУК і слип задачі воркспейсу в прев'ю (лише typecheck і юніт-тести).

## Documentation impact

- `kermanych/README.md` → «Розклад»: пункт «Personal or a workspace's»; «Where to see them» і
  скоуп ленти «Центру сповіщень» — задачі й слипи воркспейсу.
- `docs/specs/2026-11-06-scheduled-tasks.md`, рішення 6, і
  `docs/specs/2026-11-18-schedule-by-workspace.md`, рішення 2: посилання на цей документ.
