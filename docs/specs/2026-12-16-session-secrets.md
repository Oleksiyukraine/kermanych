# Секрети під замком: значення з `.env` і токени доходять до моделі лише заглушками

## Goal

Керманич сам кладе секрети туди, де агент їх читає: carried `.env`, `GIT_TOKEN`, змінні
MCP-серверів, паролі тестових акаунтів. Коли агент робить `read .env`, `cat .env` чи `set -x`
під час push, значення потрапляють у вивід інструментів, а з ним — до провайдера моделі. Пошук
точних значень у журналах omp з 1.11 знайшов їх у 26 сесіях, серед них пароль production MongoDB.

Задача — знахідка «Пропозиція фічі: «Секрети під замком»» з розкладу «Аналіз конкурентів»
(16.12, знахідка `bad6994d`). Критерії приймання:

- значення з carried `.env`, `GIT_TOKEN`, секрети MCP і паролі тестових акаунтів доходять до
  провайдера лише заглушками, навіть після `cat .env`;
- команда, в яку агент підставив заглушку, виконується зі справжнім значенням;
- для `git push` агенту не треба читати `GIT_TOKEN`: облікові дані дає credential helper;
- оператор бачить на картці сесії, що секрети приховано, і скільки їх.

## Context

- omp уміє приховувати секрети (omp `docs/secrets.md`). З `secrets.enabled: "on"` він збирає
  секрети з таких джерел: власне оточення (імена на `KEY`, `SECRET`, `TOKEN`…), паролі в
  URL-значеннях оточення, `<agent-dir>/secrets.yml`, `<cwd>/.omp/secrets.yml`, вбудовані шаблони
  токенів. У тексті для провайдера він замінює кожен на `$$NAME_HASH:hint$$`, а в аргументах
  інструментів перед виконанням відновлює. Режим за замовчуванням `auto` вивід інструментів не
  маскує. У `~/.omp/agent/config.yml` оператора ключа `secrets` немає.
- Сесії omp запускає `SupervisorService` (`createRuntime` → `RpcSession`, `--config` overlays,
  `env`). Усі запуски сходяться в `spawnOpts`.
- Промпти «Створити ПР», «Закоміти», base sync, cross-repo і «Петля після ПР» казали агенту
  прочитати `GIT_TOKEN` з `.env` через `grep` і передати його інлайн (`gitWithToken`). Від витоку
  захищало лише прохання «never echo».
- Секрети MCP записуються в `.env` проєкту (`mcp.service.ts`). Паролі тестових акаунтів лежать у
  таблиці `tester_accounts`.

## Decisions

1. **Приховує omp, а Керманич вмикає режим і дає йому список.** Кожен запуск omp із
   supervisor отримує `--config` overlay `~/.kermanych/secrets/secrets-on.config.yml` із
   `secrets.enabled: "on"` (`secretsOverlay`). Режим вмикається завжди: оператор не може
   вимкнути його налаштуванням omp.
   - Відкинуто: власне маскування в Керманичі. Він не бачить запитів до провайдера.
   - Відкинуто: читати налаштування оператора через `omp config get` на кожен запуск. Це ще
     один процес omp на старт, а режим захисний, тож у сесіях Керманича він має діяти завжди.
2. **Список лежить у `<cwd>/.omp/secrets.yml`.** Це єдине місце на рівні сесії, звідки omp
   читає список. `cwd` — це worktree, тека сесії кількох репозиторіїв або checkout проєкту для
   чату.
   - Перший рядок файлу — `# kermanych:session-secrets`. Файл без цієї позначки належить
     операторові, і Керманич його не чіпає.
   - Права `0600`, шлях іде в `info/exclude` репозиторію (`excludeFromGit`, винесено з
     `EnvFileService`).
   - Тіло — JSON-масив. YAML читає його без жодного екранування значень.
   - Файл переписується при кожному запуску агента: токен міг змінитися, а сесія могла
     з'явитися до цієї фічі. Коли приховувати нічого, свій файл видаляється.
   - У сесії кількох репозиторіїв файл лежить у теці сесії, поза кожним worktree, тож разом із
     worktree він не зникає. Коли «Завершити», видалення сесії чи відкат запуску прибрали всі
     worktree (у теці немає жодного запису з `.git`), Керманич видаляє свій файл і тимчасові копії
     `secrets.yml.*.tmp` від перерваного запису, хай що ще лежить у теці; потім `.omp/`, якщо вона
     спорожніла, і теку, якщо в ній нічого не лишилось (`dropLoneSessionSecrets` у
     `WorktreeService.dropEmptyParents`).
     Інакше файл із відкритими значеннями лишався б на диску, а наступний запуск на тій самій гілці
     відмовляв би з `session_folder_taken`. Поки в теці є worktree, сесія працює, і файл лишається.
     Файл оператора (без позначки) та всі інші записи теки Керманич не чіпає.
   - Відкинуто: глобальний `~/.omp/agent/secrets.yml`. Це файл оператора, і його бачать усі
     сесії.
   - Відкинуто: секрети через змінні оточення. Вони потрапили б у кожен підпроцес агента, і
     заглушки не мали б імен.
3. **Що вважається секретом** (`dotenvSecrets`, `carriedSecrets`):
   - кожне значення змінної, чиє ім'я закінчується (або має частину перед `_`) на `KEY`,
     `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `PASS`, `PWD`, `AUTH`, `CREDENTIAL`, `PRIVATE` чи
     `OAUTH` — у кожному carried-файлі проєкту;
   - пароль кожного connection URL, сирий і percent-decoded;
   - кожна змінна, яку бере сервер із MCP-файлів (`mcpLaunchEnv`), хай як вона зветься;
   - `GIT_TOKEN` з `.env` прив'язаного checkout (поточний) і з копії у worktree;
   - паролі тестових акаунтів проєкту;
   - з 31.12: поточний токен підключеного Git-акаунта, через який працює репозиторій
     (`2026-12-31-mask-git-account-token.md`).

   Значення коротші за 8 символів omp не приховує, тож вони не рахуються. Не приховуються й
   значення, які заглушка лише зіпсувала б (`screenSecrets`, знахідка `12e123c9`, 22.12: у
   Platinum паролі «password» і «platinum» стали заглушками в коді, шляхах, URL і в enum
   `browser_type_credential`):
   - значення, яке вже є у відстежуваному файлі будь-якого репозиторію сесії, крім його
     carried-файлів (`git grep -q -I -F -f -`, значення йде через stdin). Захисту воно не дає:
     агент і так читає ці файли. Багаторядкове значення не перевіряється, а помилка чи тайм-аут
     grep лишають значення прихованим. Одночасно шукаються не більш як 8 значень, кожне до першого
     репозиторію, де воно є;
   - слабке: до 11 символів лише з літер або лише з цифр.

   Пропущені мітки з причиною (`in-code` / `weak`) ідуть у `Session.skippedSecrets`, а підказка
   замка на картці їх називає, щоб оператор змінив слабкий пароль. Мітка кожного запису
   — ім'я змінної, `<KEY>:password` або `tester:<назва акаунта>`. Вона стає `friendlyName`
   заглушки. Значення ніде не показується.
   - Відкинуто: усі значення `.env`. Тоді `development` чи `http://localhost:3000` стали б
     заглушками в кожному файлі коду, який читає агент.
4. **git автентифікується з оточення, з прив'язкою до `origin`** (`originCredentialEnv`).
   - Для кожного репозиторію сесії з `GIT_TOKEN` і https `origin` у середовище дитини omp
     ідуть `GIT_CONFIG_KEY_n` = `credential.<origin>.helper`: спершу порожнє значення, потім
     helper, що відповідає ім'ям користувача провайдера (`tokenUsername`) і
     `$KERMANYCH_GIT_TOKEN_<i>`.
   - Записи робляться для URL із `.git` і без нього, бо git порівнює шлях точно. Записи
     додаються після наявних `GIT_CONFIG_*`.
   - Інші URL (репозиторій без токена, read-only копії, ssh) так і користуються helpers машини.
   - Змінна `KERMANYCH_GIT_TOKEN_<i>` має `TOKEN_` в імені, тож omp сам ховає її значення.
   - Перевірено на git 2.54: порожній `credential.<url>.helper` скидає системні helpers лише
     для цього URL.
   - Відкинуто: скидання без прив'язки до URL. Воно забрало б облікові дані машини для read-only
     копій.
   - Відкинуто: повертати helpers машини після свого. git після успіху викликає `store` в усіх
     helpers, і токен проєкту опинився б у keychain оператора.
   - Відкинуто: helper, що читає `.env` у момент push. Тоді треба вгадувати cwd git і
     провайдера кожного репозиторію.
5. **Промпти мають одне правило `GIT_AUTH_RULE`**: звичайний `git push`/`git fetch`, ніколи не
   читати `GIT_TOKEN` і не передавати токен самому, на 401/403/404 повідомити помилку git.
   - `gitWithToken` і `GIT_TOKEN_HOWTO` прибрано.
   - `baseSyncBlock` і `gitPushBlock` більше не беруть провайдера.
   - `CrossRepoEntry.provider` і `SupervisorService.withProviders` прибрано.
   - Типові навички `kermanych-session` і `kermanych-pull-request` переписано під правило.
   - Збережені overrides «Провізора» правило отримують: його несуть блоки, що Керманич
     дописує після інструкції.
6. **Картка: замок із кількістю.**
   - `Session.hiddenSecrets` — лише мітки, live-only. Поле ставиться в `onSpawn` кожної дитини.
   - Після виходу дитини поле лишається, тож у сесії, яку зупинив reaper, позначка не блимає.
     Після перезапуску застосунку поля немає до наступного старту.
   - `KSessionCard` показує в рядку позначок замок і число, а підказка називає мітки.
7. **Розкладові запуски без проєкту** (`ScheduleService.oneShot`) теж отримують overlay. Списку
   в них немає, бо немає проєкту, але omp ховає секретні змінні оточення й вбудовані шаблони
   токенів. Саме такий запуск зібрав докази для цієї знахідки, прочитавши `.env` усіх проєктів.
8. **Інші checkout-и воркспейсу** (знахідка з ревʼю ПР #432, 22.12). Чат «Дослідження»,
   «Розслідування» і «Перенесення фічі» отримують у системному промпті шляхи checkout-ів інших
   прив'язаних проєктів воркспейсу з дозволом їх читати (`researchProjects`). Тож у їхній список
   (`lockSecrets` → `readCheckouts`) ідуть і секрети carried-файлів цих проєктів та змінні їхніх
   MCP-серверів, а `screenSecrets` перевіряє значення й по їхніх відстежуваних файлах. Набір
   проєктів той самий, що в промпті (`workspaceCheckouts`), умова — `readsWorkspace`.
   - Credential helper для їхніх `origin` не додається: такий агент не push-ить, і токен чужого
     проєкту не має йому діставатися. Паролі тестових акаунтів цих проєктів теж не йдуть: вони в
     базі Керманича, а не в checkout-і.
   - Мітки лишаються іменами змінних без назви проєкту, як і для кількох репозиторіїв.

## Changes

- `apps/api/src/secrets/session-secrets.ts` (новий):
  - `secretsOverlay`, `SECRETS_OVERLAY`;
  - `dotenvSecrets`, `carriedSecrets`, `distinctSecrets`;
  - `secretsFileText`, `writeSessionSecrets`.
- `apps/api/src/git/git-credentials.ts`: `originCredentialEnv`, `OriginCredential`.
- `apps/api/src/git/git-exclude.ts` (новий): `excludeFromGit`. `EnvFileService` тепер
  користується ним.
- `apps/api/src/runtime/static-overlay.ts` (новий): `staticOverlay`. `noAskOverlay` тепер
  користується ним.
- `apps/api/src/supervisor/supervisor.service.ts`:
  - `spawnOpts` додає overlay, `env` і `hiddenSecrets`;
  - нові `secretRepos` і `lockSecrets`;
  - `readCheckouts` (рішення 8): інші checkout-и воркспейсу для чату, розслідування й
    перенесення фічі;
  - виклики `baseSyncBlock`/`gitPushBlock` без провайдера, `withProviders` прибрано.
- `apps/api/src/supervisor/chat-tools.ts`: `workspaceCheckouts` (спільний з `researchProjects`)
  і `readsWorkspace` (рішення 8).
- `apps/api/src/schedules/schedule.service.ts`: overlay для запусків без проєкту.
- `apps/api/src/pr-loop/pr-loop.service.ts`: `baseSyncBlock(base)`.
- `packages/core/src/agents.ts`, `cross-repo.ts`, `pr-loop.ts`, `skills.ts`, `index.ts`:
  `GIT_AUTH_RULE` замість токенових кроків.
- `packages/core/src/types.ts`: `Session.hiddenSecrets`.
- `apps/ui/src/components/kit/KSessionCard.vue`, `KIcon.vue` (`lock`), i18n
  `kit.sessionCard.secrets` (uk, en).
- Тести:
  - `apps/api/test/session-secrets.spec.ts` (новий): відбір секретів, файл, `info/exclude`,
    чужий файл, справжній `git credential fill` для кількох `origin` і провайдерів;
  - `supervisor.synergy.spec.ts`: запуск у справжньому worktree пише список, дає `env` для git
    і показує `hiddenSecrets`; чат «Дослідження» з двома прив'язаними проєктами воркспейсу
    отримує в списку значення з `.env` обох (рішення 8);
  - оновлено `supervisor.skills.spec.ts`, `supervisor.synergy.spec.ts`, `supervisor.pr.spec.ts`
    і core `agents`, `cross-repo`, `pr-loop`.
- `README.md`: розділ «Secrets under lock («Секрети під замком»)», речення про push агента в
  «Git providers» і в задачах кількох репозиторіїв.

## Verification

- `pnpm --filter @kermanych/core build`, `tsc --noEmit` у core, `tsc --noEmit` в api,
  `vue-tsc --noEmit` в ui: без помилок.
- core vitest (`agents`, `cross-repo`, `pr-loop`, `skills`): 54/54.
- api vitest:
  - `session-secrets`, `env-exclude`, `env-file`, `git-setup`, `minion`, `schedules`,
    `supervisor.skills`, `supervisor.synergy`, `supervisor.pr`, `base-sync`, `cross-repo`,
    `pr-loop`, `testing`, `supervisor.triggers`, `rpc-session.config`: 272/272;
  - усі `supervisor*` специ, а також `compact.deliver`, `create-guards`, `file-tree`,
    `findings`, `finish`: 367/367.
- ui vitest `i18n-compile`, `i18n-completeness`, `i18n-plural`: 36/36.
- Наскрізна перевірка зі справжнім omp 19.6.1 і `claude-haiku-4-5` у тимчасовій теці:
  - Список згенеровано через `writeSessionSecrets`, omp запущено з overlay.
  - Після `cat .env` модель описала `GIT_TOKEN` і `JWT_SECRET` як значення, що починаються з
    `$$GITTOKEN_…`/`$$JWTSECRET_…`. Довжина `DB_URI` зросла з 56 до 78 символів: пароль
    замінено заглушкою.
  - Команда `printf %s "<JWT_SECRET як модель його бачить>" | shasum -a 256` дала хеш
    справжнього значення, тобто заглушку відновлено перед виконанням.
  - Сесійний файл omp (`~/.omp/agent/sessions/…jsonl`) після `cat .env` містив
    `$$JWTSECRET_…$$` і жодного входження значення.
- UI: живий preview (seed-дані). Двом сесіям через store вписано `hiddenSecrets`, бо seed не
  запускає omp. На картках з'явилися замок із «3» і «1», підказка: «Секрети під замком: 3 —
  модель бачить лише заглушки. GIT_TOKEN, JWT_SECRET, DB_ATLAS_URI:password».

Не перевірено:

- `git push` агента до справжнього GitHub із helper з оточення. Перевірено `git credential fill`
  на тих самих записах конфігурації, а не мережевий push.
- Сесії кількох репозиторіїв зі справжнім omp: є лише unit-перевірка `originCredentialEnv` для
  кількох `origin`.
- Що саме omp кладе в RPC-події, які показує транскрипт Керманича. Там можуть бути і заглушки,
  і відновлені значення.

## Documentation impact

`kermanych/README.md`:

- новий розділ «Secrets under lock («Секрети під замком»)»;
- «Git providers» (як агент push-ить);
- задачі в кількох репозиторіях (push кожного репозиторію).

Типові навички `kermanych-session` і `kermanych-pull-request` у `packages/core/src/skills.ts`
описують новий спосіб автентифікації.
