# План відстеження: Керманич (PostHog)

Код: `kermanych/apps/ui/src/lib/telemetry.ts` — єдина обгортка над `posthog-js`; назви подій там
задані типом `TelemetryEvent`, назви фіч — типом `Feature`, тож подія поза цим планом не
скомпілюється. Рішення і приватність: `docs/specs/2026-12-21-posthog-product-analytics.md`.

## Продукт і аудиторія

Керманич — десктопний застосунок (Electron; також веб-збірка для розробки), що запускає кілька
агентних сесій паралельно: кожна сесія — окремий git worktree і агент (`omp`, Claude Code, Codex).
Задачі живуть на спільній дошці команди (Supabase), виконання — локально.

Аудиторія: розробники та тімліди невеликих команд. Новий користувач входить через GitHub, GitLab або
Bitbucket і бачить порожній застосунок, доки не створить воркспейс і проєкт або доки його не запросять.

Що команда хоче зрозуміти:

1. Перші кроки: чи доходять нові люди від входу до першої сесії агента і першого PR, і де зупиняються.
2. Які фічі використовують, а про які не знають.
3. Де в людей виникають проблеми: помилки, збої сесій, зламані кроки.

## Ключові воронки і цілі

Цільові значення команда задасть після перших 4 тижнів даних (базова лінія); до того воронки
служать для пошуку кроку з найбільшим відсівом. Базову лінію й воронки рахують лише з
`build = release`: збірка `quasar dev` з ключем в `apps/ui/.env` має ті самі `app_version` і `client`.

### 1. Перший запуск (новий воркспейс)

`sign_in_started` → `sign_in_completed` → `ai_provider_chosen` (`first_run = true`) →
`workspace_created` → `project_wizard_opened` → `project_created` → `task_created` →
`session_started` → `prompt_sent` → `pr_opened`

`session_started` і `pr_opened` рахують без `role in (schedule, minion)`: сесії «Розкладу» і
Посіпаки запускаються самі, а не людиною, і завищили б крок «перша сесія». `task_created` рахують
без `via in (finding, testRun)`: таку картку людина подає з проблеми, яку знайшов агент, а не
створює сама.

Де відсів: `sign_in_failed`, `runtime_check_failed` (`where`, `missing_tools`),
`project_wizard_step_viewed` (останній крок перед виходом), `project_wizard_failed` (`stage`), `project_wizard_closed` (`step`).

### 2. Запрошений учасник

`sign_in_completed` → `welcome_screen_viewed` (`state = connect` або `no-workspace` з
`welcome_action_clicked`/`copy_invite_email`) → `project_wizard_opened` (`mode = connect`) →
`project_connected` → `session_started`

### 3. Чекліст «Розпочати»

`onboarding_checklist_opened` → `onboarding_card_done` (`card`) → `onboarding_checklist_dismissed`
(`done_count`, `required_left`).

### 4. Використання фіч

Воронка порад: `advice_shown` → `advice_action` (`action`), з розбивкою за `code`.

Тренд `feature_used` з розбивкою за `feature` (унікальні користувачі за тиждень) поруч із `$pageview`
за `screen`. Фіча, яку бачать (`$pageview` її екрана), але не використовують — проблема зрозумілості;
фіча без переглядів — проблема видимості. Також `session_started` за `runtime` і `role`,
`task_created` за `via` (звідки картка, див. нижче), `integration_connected` за `integration`.

### 5. Проблеми

`error_shown` за `message` і `screen`, `api_request_failed` за `path` і `status`, `session_failed` за
`error_code`, `$exception` (Error tracking), `$rageclick` і `$dead_click` за `$pathname`,
`session_expired`, `session_paused_by_limit`, `feedback_sent`.

## Події

Спільні властивості кожної події (super properties): `app_version`, `client` (`desktop`/`web`),
`ui_language`, `build` (`dev` — `quasar dev`, `release` — зібраний застосунок). Особа: внутрішній
`user.id` Supabase; властивості особи `sign_in_provider`, `agent_provider`.
`$current_url`/`$pathname` — шлях екрана з назв маршрутів
(`kermanych://app/settings/app-general`), ніколи не справжня адреса.

| Подія | Де надсилається | Властивості | Воронка |
|---|---|---|---|
| `$pageview` | `router/index.ts` (`afterEach`); `stores/settings-dialog.ts` (модалка налаштувань проєкту чи воркспейсу — `screen = settings`, `section = project-…` / `workspace-…`, як коли це був екран) | `screen`, `section` | 4 |
| `sign_in_started` | `pages/LoginPage.vue` (`signIn`) | `provider` | 1 |
| `sign_in_failed` | `pages/LoginPage.vue` (`signIn`, catch) | `provider`, `error` (очищений текст) | 1, 5 |
| `sign_in_completed` | `router/index.ts` (watcher `auth.user`; повернення OAuth у веб-збірці). Не надсилається, коли збережена сесія дочекалась мережі після старту без зв'язку: це не вхід | `provider` | 1, 2 |
| `signed_out` | `stores/auth.ts` (`apply(null)`) | — | — |
| `session_expired` | `stores/auth.ts` (`expire`: локальний api відмовив і в повторній передачі сесії після 401) | — | 5 |
| `ai_provider_chosen` | `stores/auth.ts` (`chooseProvider`) | `provider`, `first_run` | 1 |
| `runtime_check_failed` | `components/onboarding/ProviderTools.vue` (гейт), `layouts/MainLayout.vue` (пілюля в шапці) | `code`, `where`, `missing_tools`, `provider` (див. нижче) | 1, 5 |
| `welcome_screen_viewed` | `components/onboarding/WelcomeScreen.vue` | `state` (`offline`/`no-workspace`/`no-project`/`connect`) | 1, 2 |
| `welcome_action_clicked` | `WelcomeScreen.vue` | `action` (`create_workspace`/`copy_invite_email`/`retry_offline`) | 1, 2 |
| `workspace_created` | `layouts/MainLayout.vue` (`submitCreateWorkspace`) | `from_welcome_screen` | 1 |
| `project_wizard_opened` | `stores/onboarding.ts` (`openWizard`) | `mode`, `from_welcome_screen` | 1, 2 |
| `project_wizard_step_viewed` | `components/onboarding/ProjectWizard.vue` (`watch(step)`; перший крок `token` покриває `project_wizard_opened`) | `mode`, `step` (`repo`/`place`/`create`, `token` — коли повертаються назад) | 1, 2 |
| `project_wizard_failed` | `ProjectWizard.vue` (`runCreation`, onError) | `mode`, `stage`, `repo_source`, `auth_failed`, `cancelled`, `error_code` | 1, 5 |
| `project_wizard_closed` | `ProjectWizard.vue` (`close`, лише незавершений) | `mode`, `step`, `failed` | 1, 2 |
| `project_created` | `ProjectWizard.vue` (`runCreation`); `MainLayout.vue` (`submitCreate`, швидка форма) | `method` (`wizard`/`quick`), `git_provider`, `repo_source` або `platform`, `has_remote` | 1 |
| `project_connected` | `ProjectWizard.vue` (`runCreation`, режим `connect`) | `method`, `git_provider`, `repo_source` | 2 |
| `onboarding_checklist_opened` | `stores/onboarding.ts` (`show`) | `done_count`, `required_left` | 3 |
| `onboarding_card_done` | `stores/onboarding.ts` (`markAck`, `toggleAck`) | `card`, `via` (`opened`/`checkbox`) | 3 |
| `onboarding_checklist_dismissed` | `stores/onboarding.ts` (`dismiss`) | `done_count`, `required_left` | 3 |
| `task_created` | `stores/board.ts` (`createTask`) | `via` (див. нижче), `kind`, `deep_analysis`, `marketer`, `auto_run`, `from_tracker`, `multi_repo`, `has_images` | 1, 4 |
| `session_started` | `stores/orchestrator.ts` (`session_update`, нова сесія після snapshot) | `runtime`, `kind`, `role`, `from_task`, `multi_repo` | 1, 2, 4 |
| `prompt_sent` | `stores/orchestrator.ts` (`sendMessage`); нативна сесія (TUI) сюди не потрапляє | властивості сесії + `mode`, `voice`, `has_images` | 1 |
| `pr_opened` | `stores/orchestrator.ts` (`prOpened` false → true) | властивості сесії | 1 |
| `session_merged` | `stores/orchestrator.ts` (статус → `merged`) | властивості сесії | 1 |
| `session_failed` | `stores/orchestrator.ts` (статус → `error`) | властивості сесії + `error_code` | 5 |
| `session_paused_by_limit` | `stores/orchestrator.ts` (статус → `paused_limit`) | властивості сесії | 5 |
| `integration_connected` | `pages/ManagementIntegrationsPage.vue` (`*ConnectFinish`) | `integration` (`jira`/`linear`/`plane`/`slack`) | 4 |
| `feedback_sent` | `stores/feedback.ts` (`send`) | `kind`, `images`, `screen` | 5 |
| `feature_used` | див. нижче | `feature` + свої | 4 |
| `advice_shown` | `stores/notification-center.ts` (`toastAdvice`, тост «Поради» показано) | `kind` (`setup`/`feature`), `code` (`setup` або код поради, див. нижче) | 4 |
| `advice_action` | `stores/advice.ts` (`act`), `components/assistant/SetupAdviceView.vue` | `kind` (`setup`/`feature`), `code`, `action` (див. нижче) | 4 |
| `api_request_failed` | `lib/api.ts` (`send`), не частіше раза на хвилину для того самого ключа | `method`, `path` (шаблон, `:id`), `status` (0 — api недосяжний), `error_code` | 5 |
| `error_shown` | `stores/orchestrator.ts` (`notify`, `kind = error`), не частіше раза на хвилину | `message` (очищений, ≤200 символів), `screen` | 5 |
| `$exception` | PostHog (вікно) і `boot/telemetry.ts` (`app.config.errorHandler`) | стек без імені користувача в шляхах | 5 |
| `$autocapture`, `$rageclick`, `$dead_click` | PostHog | текст і атрибути елементів замасковано | 5 |

### `runtime_check_failed`

На машині бракує інструмента або omp не працює (`docs/specs/2026-12-31-first-run-diagnostics.md`).

- `where`: `provider_gate` — людина бачить це в гейті вибору провайдера; `top_bar` — гейт пройдено або
  його не було, у шапці стоїть пілюля. У воронці першого запуску `provider_gate` без пізнішого
  `ai_provider_chosen` означає, що людина зупинилась на гейті, а `top_bar` після нього — що вона пішла
  далі без робочого omp.
- `code`: `omp_binary_missing`, `omp_not_authenticated`, `omp_catalog_unreadable`; `tool_missing` — omp
  працює, але бракує іншого інструмента; `unknown` — причину не розпізнано. Пілюля шле лише перші два.
- `missing_tools`: чого немає в PATH із потрібного провайдеру — масив із `git`, `omp`, `claude`, `codex`.
- `provider`: `omp`, `claude-code`, `codex` або `none`, поки вибору немає.

Гейт шле подію раз на кожну нову відповідь, поки відкритий (інший вибір може додати `claude` чи
`codex`); пілюля — раз на кожну появу, тобто й на кожен запуск вікна, поки omp не працює. Тому людей
рахують за унікальними користувачами, а не за кількістю подій. Події до 2026-12-31 мають лише `code` і
`where = provider_gate`.

### `advice_action`

«Поради» (`docs/specs/2026-12-25-cuk-setup-and-feature-advice.md`). При `kind = setup` `code` — `setup` для
картки налаштування проєкту або ключ пункту переліку (`worktree`, `mcp`, `testAccounts`, …;
`SETUP_ITEMS` у `packages/core/src/advice.ts`). При `kind = feature` `code` — код поради (`FEATURE_TIPS`
там само):

- з приводом: `worktree-setup`, `minion`, `tester`, `live-preview`, `deep-analysis`, `remote`, `dictation`,
  `findings`, `schedule`;
- знайомства: `synergy`, `testing`, `research`, `investigation`, `marketer`, `screen-capture`, `terminal`,
  `session-browser`, `native`, `skill-import`.

Проєкт і число з тексту поради не передаються.

| `action` | `code` | Що сталося |
|---|---|---|
| `view` | `setup` або код поради | «Переглянути» в тості |
| `open` | `setup` | клік по картці, відкрито перелік |
| `open` | ключ пункту | кнопка пункту, відкрито його екран |
| `open` | код поради | кнопка поради, відкрито її місце |
| `later` / `dismiss` | `setup` або код поради | «Пізніше» / «Не цікаво» на картці |
| `mute_item` | ключ пункту | «Не цікаво» на пункті переліку |

### `task_created.via`

Звідки подано картку. Форма задачі передає місце, з якого її відкрили (`TaskEditorOrigin` у
`lib/task-editor.ts`); асистенти, що створюють картку без форми, — власне значення (`TaskVia` у
`stores/board.ts`).

| `via` | Звідки картка |
|---|---|
| `agents` | форма: «Нова задача» на «Агентах» або в меню воркспейсу чи проєкту в бічній панелі |
| `board` | форма: «Нова задача» на «Дошці» |
| `selection` | форма: виділений текст у лозі («Агенти», «Синергія», «Дослідження») або ⊕ у «Дослідженні» |
| `slip` | форма: «Створити задачу» з картки запуску «Розкладу» в центральному терміналі |
| `doc` | форма: «Задача з документа» |
| `finding` | форма: знахідка агента |
| `testRun` | форма: проблеми тестового прогону |
| `portGuide` | форма: «Створити задачу →» під гайдом «Перенесення фічі» |
| `delegation` | «Доручення»: «Правити» (форма) або «Запустити» на картці (без форми) |
| `synergy` | «Синергія»: «Задача →» (форма) або «Імплементувати» (без форми) |
| `research` | ▶ у «Дослідженні» (без форми) |
| `cuk` | ЦУК (без форми) |
| `management` | асистент «Менеджменту» (без форми) |

Події до 2026-12-23 мають з форми лише `via = form`, без місця; це тільки dev-збірка.

### `feature_used.feature`

Ті самі виклики `trackFeature`, а також `prompt_sent`, рахує ще й локальний лічильник порад (таблиця
`feature_use` на машині користувача). Він не залежить від перемикача статистики й від ключа PostHog, і
назовні з нього нічого не йде.

| `feature` | Де | Додаткові властивості |
|---|---|---|
| `voice_conversation` | `stores/voice.ts` (`start`, зʼєднання відкрито) | — |
| `voice_dictation` | `stores/dictation.ts` (`start`, `phase = live`) | — |
| `session_browser` | `stores/browser.ts` (`navigate`, не ефемерний) | — |
| `live_preview` / `device_preview` | `stores/orchestrator.ts` (`startPreview`) | `restart`, `platform` |
| `terminal` | `stores/terminal.ts` (`open`, термінал створено) | — |
| `remote_control` | `stores/remote.ts` (`setEnabled(true)`) | — |
| `mcp_server_added` | `components/settings/McpServerEditor.vue` (`save`, новий сервер) | — |
| `skill_saved` / `skill_imported` | `components/settings/SkillsLibraryPanel.vue` (`saveSkill`) | — |
| `finding_dismissed` / `finding_filed` | `composables/useFindingDecisions.ts` | `finding_kind`, `target` |
| `findings_triage_started` | `components/findings/TriageStart.vue` (розбір запущено) | `count` |
| `findings_triage_confirmed` | `composables/useFindingDecisions.ts` (`decideTriage`) | `count` |
| `qa_run` | `stores/orchestrator.ts` (`runTester`) | — |
| `testing_run` / `testing_exploration` | `stores/testing.ts` (`startRun`, `startExploration`) | — |
| `central_terminal` | `stores/assistant-overlay.ts` (`show`) | `panel` |
| `cuk_message` | `stores/cuk-chat.ts` (`send`) | `files` |
| `schedule_run_now` | `stores/schedules.ts` (`runNow`) | — |
| `management_assistant_message` | `stores/management-chat.ts` (`send`) | `section`, `files` |
| `screen_capture` | `layouts/MainLayout.vue` (`onCaptureShot`) | `into_session` |
| `decision_form_answered` | `components/kit/KDecisionForm.vue` (`send`) | — |
| `break_game` | `stores/nail-game.ts` (`show`) | — |

Що ніколи не надсилається: email, імʼя, GitHub-логін, тексти задач, повідомлень і промптів, код,
шляхи до файлів, назви гілок, URL, ідентифікатори проєктів і сесій.
