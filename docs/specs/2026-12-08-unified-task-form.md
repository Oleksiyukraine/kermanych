# One task form: every place that files a Kermanych card opens the same editor

- **Date:** 2026-12-08
- **Scope:** `apps/ui` (a new `TaskEditor`, its host and store; «Агенти», «Дошка», «Синергія»,
  «Дослідження», «Знахідки», «Тестування», the ЦТ schedule slip; the three filing dialogs removed),
  `apps/ui/src/lib` (the editor's presets, defaults and card mapping), i18n, `kermanych/README.md`.
- **Builds on:** `2026-11-14-persist-input-drafts.md` (draft keys), `2026-12-05-multi-repo-tasks.md`
  («Репозиторії», «Задача з документа», `source`), `2026-12-02-marketer-agent.md` (the three card
  modes), `2026-10-23-minion-auto-run.md` (auto-run, the author rule), `2026-11-09-merge-design-into-synergy.md`
  (Синергія «Задача →»), `2026-10-13-agent-findings.md`, `2026-12-08-findings-inbox.md` and
  `2026-12-02-testing-scenarios.md` (filing to the board, Jira or Plane).
- **Status:** decisions settled with the operator (deep analysis); implemented.

## Goal

The operator: «У керманича є декілька форм створення задач. І це мені не подобається» — is it worth
one component, one source of truth?

Five forms create or edit the same cloud row (`tasks`), and they have drifted apart:

| # | Form | Opened from | Code |
|---|---|---|---|
| 1 | «Нова задача» (create, edit, launch) | «Агенти»: the split button and its ▾ modes, a card in «Задачі», a transcript selection «+ Задача», the ЦТ slip «Створити задачу» | inline in `AgentsPage.vue` (template 1091–1490, script 3380–3963) |
| 2 | The board's card editor (create, edit) | «Дошка»: «Нова задача», a card, `?task=<id>` from a filed finding | inline in `BoardPage.vue` (template 229–432, script mostly 1369–1674) |
| 3 | «Задача з документа» | a session's «Документація», «Задача →» | `components/docs/DocTaskDialog.vue` |
| 4 | Синергія «Задача →» | a «Синергія» prototype | `components/synergy/SynergyTaskDialog.vue` |
| 5 | «Задача зі знахідки» (board / Jira / Plane) | a session's «Знахідки», «Знахідки» on «Дошка», a test run's problems | `components/agents/TaskFilingDialog.vue` |

What the drift is, from the code:

- **One card, two editors.** A card opened from «Задачі» gets form 1, the same card on «Дошка» gets
  form 2. Form 2 has no «Глибокий аналіз», «Маркетолог», «Гілка» slug, worktree switch, base-branch
  list (a free-text field instead), «Приховати з дошки» or «Режим» (`BoardPage.vue:344`: «This form
  does not show «Глибокий аналіз»»). Form 1 has no «Виконавець»: its card is always the operator's.
- **Different defaults.** A new card is the operator's from «Агенти» and nobody's from «Дошка»; the
  prefix is `feature` there and blank here. Forms 3–5 take the project's model and effort silently
  and show neither, nor the estimate.
- **Every feature was built twice:** Хелпери (`532357b1`), @файли (`47384980`), dictation
  (`843f3155`), the estimate (`5553bcfd`, its spec: «It sits in both forms»), «Репозиторії»
  (`2f167774`). The branch slug never reached the board (`2026-11-24-branch-prefix-in-branch-field.md`,
  decision 5).
- **Different look.** Form 1 is 880px, two columns, its own inputs; the others are 720px, one column,
  kit fields.
- **A selection behaves differently:** on «Агенти» it opens form 1; in «Синергія»
  (`SynergyPage.vue:629`) and «Дослідження» (`ResearchAssistant.vue:485`, also its ⊕) it files a
  card at once.

No earlier attempt at one editor exists in the history.

Screens: `docs/design/2026-12-08-task-forms/screens/` — `agents-launcher-new@1440.png` (form 1
today), `finding-filing@1440.png` (form 5 today), and two mock-ups made over the live form 1 in the
preview (DOM only): `mock-full-finding@1123.png`, `mock-folded-finding@1123.png`.

## Decisions

Decisions 1–8 are the operator's (each was the recommended option). Decisions 9–14 are details the
interview delegated to the implementation; they are written here so the review can overrule them.

1. **All five forms become one `TaskEditor`.** It holds the card's fields, their defaults, the
   checks, the drafts and the mapping to `TaskInsert` / `TaskPatch`. The context flows open the same
   editor with their prefill, their own block and their own step after the create. A field added to
   the card is added once and shows everywhere. Rejected: one editor for «Агенти» and «Дошка» only,
   with the three dialogs kept compact from shared blocks — they would still hide the model, the
   effort and the estimate, and half the drift stays. Rejected: shared logic without shared UI — the
   same card keeps two editors.

2. **A selection opens the editor everywhere.** In «Синергія» and «Дослідження» a text selection
   and «Дослідження»'s ⊕ open the editor prefilled (text, title from its first line), as «Агенти»
   already does; nothing is filed without a click. Not forms, and unchanged: «Дослідження» ▶
   (promote to an agent), «Синергія» «Імплементувати», the ЦУК and «Менеджмент» chat actions. They
   take their defaults from the same module (decision 13).

3. **The Jira, Linear and Plane editors stay out.** `JiraIssueEditor`, `LinearIssueEditor`,
   `PlaneIssueEditor` and the tracker launch dialogs edit another system's issues with fields of
   their own (priority, labels, dates, parent).

4. **The layout is «Нова задача»'s two columns.** Left: the task text (Хелпери, @файл, images,
   dictation), «Назва задачі», «Модель» + «Рівень роздумів», the three modes. Right: «Репозиторії»,
   «Виконавець», «Гілка», «Оцінка, год», «Режим», worktree with its base, «Приховати з дошки».
   - **In a context flow the launch parameters are folded** (document, Синергія «Задача →», a
     finding or test run, a selection): «Модель», «Рівень роздумів», «Гілка», «Оцінка», «Режим»,
     worktree and «Приховати» sit behind one row «Параметри запуску ▸ fix/… · worktree від main ·
     Керманич», which opens on a click (`mock-folded-finding@1123.png`). «Нова задача» and editing
     a card show everything. Rejected: everything everywhere (a finding's form becomes a long
     scroll); folded everywhere (the model and branch, read every day in «Нова задача», behind a
     click).

5. **«Виконавець» is in every flow; its default depends on where the editor opened.** From
   «Агенти» (the button, its modes, a selection there, «Синергія» and «Дослідження» selections and ⊕)
   — the operator: «Задачі» is their own list. From «Дошка», a document, Синергія «Задача →», a
   finding or a test run — «не призначено»: the shared backlog. As today, now visible and
   changeable. Rejected: always «я» (board and findings cards leave the shared backlog unless
   unpicked); always «не призначено» («Нова задача» on «Агенти» stops landing in «Задачі»).

6. **The same buttons everywhere: «Створити» (editing: «Зберегти») and «Запустити ⌘⏎».**
   «Запустити» creates (or saves) the card and starts its agent on this machine; it is enabled when
   every repository of the card is bound here and the card is not someone else's, and the footer
   says why otherwise (today's launcher hint). «В беклог» becomes «Створити». Exceptions: Jira or
   Plane picked — «Створити» only; Синергія «Задача →» — no «Запустити», «Імплементувати» already
   does that; «Задача з документа» keeps «Копіювати». Editing keeps «Видалити», and the board's
   edit-only «Позначити зупиненою». A repository not bound here blocks «Запустити» with the reason,
   and a single one offers «Підключити теку…» beside it: the project wizard in «Підключити» mode,
   with the form waiting under it (the board's editor did the same through its binding modal,
   which is gone with it). The launch's refusals are worded as the board worded them («Задачі вже
   немає», «щойно забрав інший учасник»…). Rejected: «В беклог» as the name everywhere; each place
   its own buttons.

7. **After «Створити» the operator stays where they were.** A toast «Задачу створено» with
   «Відкрити», which shows the card where it lives («Задачі» when it is the operator's, «Дошка»
   otherwise). Kept: «Агенти» switches to «Задачі» as today; on «Дошка» the card appears in place, no
   toast action. A selection in «Синергія» no longer jumps to «Агенти». «Запустити» goes to the new
   session as today.

8. **«Куди: Дошка / Jira / Plane» only where it is today:** a session's «Знахідки», «Знахідки» on
   «Дошка», a test run's problems. With Jira or Plane picked, the right column shows their fields
   (board or project, issue type, Plane priority) in place of the card's. Rejected: in every new
   task — a new feature, and a card cannot move to a tracker later anyway.
   *Superseded by `2026-12-09-tracker-target-in-every-new-task.md`: «Куди» is in every new task.*

9. **One component, two ways to mount it.** `components/tasks/TaskEditor.vue` takes a preset (where
   it opened: `agents`, `board`, `selection`, `doc`, `synergy`, `finding`, `testRun`, `slip`), the
   prefill, an optional slot (a test run's problem checkboxes) and the hooks before and after the
   create. One host instance lives in `MainLayout` and opens through `stores/task-editor.ts`
   (`openTaskEditor`), for every flow that needs no slot: «Агенти», «Дошка», selections, ⊕, the ЦТ
   slip. That replaces `orchestrator.requestNewTask` / `newTaskRequest` and the jump to «Агенти» it
   needed. A flow with a slot (a test run) mounts its own instance, as it mounted
   `TaskFilingDialog` before.

10. **The context flows keep their behaviour inside the editor.**
    - «Задача з документа»: «Репозиторії» offers `docTaskTargets` as today; the document's
      screenshots are the card's images (removable); «Глибокий аналіз» is ticked for an API request,
      as `docTaskDeepAnalysis` says; `source` is stored.
    - Синергія «Задача →»: before the create, the branch is pushed; after it, the session is
      closed. A refused push files nothing, a failed close keeps the card and says so, a second
      click closes instead of filing again (today's `filed` map). The pages' screenshots are the
      card's images. «Режим» is «Керманич» only.
    - A finding or test run: `findingKind` and the `fix` prefix for a bug or a vulnerability, as the
      old `findingTaskInsert` did; the caller's `record` runs after the create, and a throw keeps
      the editor open with its edits. Once the card (or the Jira/Plane issue) exists, a retry only
      records it again — it is not filed twice.
    - The ЦТ slip: `onCreated` takes the run and files its findings, as today.

11. **The board's edit-only parts move in.** The QA checklist goes under the modes in the left
    column, «Джерело» is a hint under «Репозиторії», the stale-card note sits in the footer. A
    change of «Виконавець» and a QA tick are saved at once, as on the board today. Images attached
    while editing are appended to the card on «Зберегти» (`board.addTaskImages`, which the old
    launcher used after a launch); a new card's go up with it. «Виконавець» offers «я» while the
    workspace's roster is unread, so a card that starts as the operator's never shows a raw id.

12. **Drafts keep their keys:** `newTaskDraftKey(project)`, `taskDraftKey(card)`,
    `doc-task:<session>:<path>`, `synergy-task:<session>`, a finding's own key. A selection keeps no
    draft, as today. Drafts typed before the change survive it.

13. **One module answers what a new card starts as.** `lib/task-editor.ts` (moved from
    `lib/tasks-view.ts`'s `taskInsertFromDraft` / `taskPatchFromDraft` and `lib/findings.ts`'s
    `findingTaskInsert`): the preset → the initial fields (project, model and effort from the
    project's defaults, prefix, modes, assignee, folded or not), the checks, the insert and the
    patch. The chat actions (ЦУК, «Менеджмент»), «Дослідження» ▶ and «Синергія» «Імплементувати»
    build their insert through it too.

14. **The fold is not remembered.** Each context open starts folded; «Нова задача» and editing
    start unfolded.

15. **Captions become an ⓘ right of the section's name** (the operator, after the first preview). A
    caption is read once or twice and then only takes room, so each section's, checkbox's and
    «Режим»'s explanation moved into a `KInfoTip` beside its name: the app tooltip (`v-tip`) on
    hover, focus or click — `v-tip.sticky` keeps it on the click that asked for it. What must be
    seen without asking stays a visible line: an invalid estimate, the branch a typed name turns
    into, «Джерело», the images note.

16. **The right column is shorter** (the operator, same review). «Репозиторії» and «Виконавець» are
    one section, «Репозиторії й виконавець», its two lists one under the other and its ⓘ saying the
    second is the assignee; «Ізолювати у worktree» and its «від» sit under «Гілка» as one section,
    so the worktree row's ⓘ says where the branch is checked out and «Гілка»'s says only who names
    it.

17. **No «Маркетолог» checkbox in the form** (the operator: the marketer is to be reworked in its own
    task). A card becomes one only from the «Нова задача» ▾ menu; a marketer card keeps the mode
    on save, and «Глибокий аналіз» and auto-run stay disabled on it with the reason in their ⓘ.

### Out of scope

- The Jira, Linear and Plane issue editors and launch dialogs (decision 3).
- New card fields, new modes, filing to a tracker from «Нова задача» (decision 8).
- Data: no migration and no backfill; the `tasks` row is unchanged.

## Changes

1. `lib/task-editor.ts`: origins, the form's fields, a new card's start and a stored card's, the
   checks, the insert and the patch, `quickTaskInsert` for the flows without a form, `findingPrefix`.
   `taskInsertFromDraft` / `taskPatchFromDraft` / `LauncherDraft` (`lib/tasks-view.ts`) and
   `findingTaskInsert` (`lib/findings.ts`) removed; `isStaleTask` moved to `lib/tasks-view.ts`.
2. `components/tasks/TaskEditor.vue` (from «Нова задача»'s markup and styles, with the board's
   edit-only parts, «Куди», the fold, the publish hatch, the context hooks), `stores/task-editor.ts`
   and the host in `MainLayout.vue`; `composables/useTrackerTargets.ts` (Jira/Plane probing and
   filing, moved out of the findings dialog); `composables/useDocTaskRequest.ts` (the document
   read, moved out of the document dialog).
3. «Агенти»: the inline launcher removed (template, ~600 lines of script, its styles); the button,
   its ▾ modes, a «Задачі» card, a transcript selection and «Задача →» on a document open the editor.
4. «Дошка»: the inline editor, the binding modal and the launch path removed; «Нова задача», a card
   and `?task=<id>` open the editor, «Позначити зупиненою» stays the board's.
5. A session's «Знахідки», «Знахідки» on «Дошка» (`useFindingDecisions`), a test run (its own
   instance with the problem picker in the `above` slot), Синергія «Задача →», «Синергія» and
   «Дослідження» selections and ⊕, the ЦТ slip: the editor. `DocTaskDialog.vue`,
   `SynergyTaskDialog.vue`, `TaskFilingDialog.vue` and `orchestrator.requestNewTask` removed.
6. ЦУК and «Менеджмент» chat actions, «Дослідження» ▶ and «Синергія» «Імплементувати» file through
   `quickTaskInsert`: a «Менеджмент» ticket now carries the project's model and effort.
7. uk/en: the `taskEditor` namespace; the dead keys of `agents.launcher`, `board.editor`,
   `board.binding`, `board.launchHint`, `board.launchError`, `agents.docTask`,
   `agents.findings.dialog`, `synergy.handoff`, `research` and `chat` removed.
8. README.

## Verification

- `apps/ui`, `vitest run --maxWorkers=4`, the whole suite: 1253 passed in 119 files. New
  `test/task-editor.spec.ts` (17): the insert and the patch (the old mapper tests, moved), the
  opener's columns over the form's, the assignee and the fold per origin, a new card's seed and
  project defaults, a stored card's fields, the form's checks, a finding filed without the form.
  `test/management-tickets.spec.ts` mocks the orchestrator's `projects` now that a ticket takes
  its model and effort from them.
- `vue-tsc --noEmit` in `apps/ui`: clean but for the `src-electron` «Cannot find module
  '@kermanych/api'» errors of an unbuilt api package.
- Preview (seeded, no cloud): «Нова задача» on «Агенти» and its ▾ «Глибокий аналіз» opened the
  form with the mode's heading, «Виконавець» «я», the name taken from the typed text; «Знахідки» on
  «Дошка» → «Створити задачу →» opened it as «Задача зі знахідки» with «Куди» (Jira and Plane
  disabled with their reasons), «не призначено», the `fix` prefix and the launch parameters folded
  into one line, which unfolded on a click; «Створити» there was refused by the cloud («permission
  denied for table tasks» — the preview has no cloud), and the form stayed open with «Задачу не
  створено — причина в сповіщенні».
- Not verified, for the operator's app (the preview has no cloud project, a seeded session has no
  document, transcript or prototype): «Нова задача» and a card on «Дошка», a card of «Задачі», every
  real create, save and launch, Jira and Plane filing, «Задача з документа», Синергія «Задача →»
  push and close, a selection in «Агенти», «Синергія» and «Дослідження», a test run's filing, a ЦТ
  slip.

## Documentation impact

`kermanych/README.md`: a new «One task form» section under «Workspaces, projects and tasks», and
the places that named the old forms — «Нова задача» and «В беклог» (now «Створити»), the board's
card editor, «Задача з документа», Синергія «Задача →», a finding and a test run's filing, drafts,
dictation, a selection and ⊕ in «Дослідження» (now opens the form), the ЦТ slip (opens the form in
place instead of on «Агенти»).
