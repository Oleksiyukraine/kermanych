// apps/api/src/cuk/cuk-prompt.ts
// The text ЦУК («Центр управління Керманича») is handed each turn: the contract on the first
// one, the state digest the browser sent on every one, then the operator's words. Spec:
// docs/specs/2026-11-04-cuk-control-console.md (decisions 3, 4, 5, 11); the schedule verbs and
// their context rows: docs/specs/2026-11-06-scheduled-tasks.md (decisions 2, 3, 7, 9); the setup and tip rows:
// docs/specs/2026-12-25-cuk-setup-and-feature-advice.md (decision 11); the findings, the plan's
// windows, the pull requests, the schedule's results and the assignee:
// docs/specs/2027-01-02-cuk-work-state-digest.md.
//
// Ukrainian like management-prompt.ts, and for its reason: the body is the tested contract,
// and only the «answer in X» line follows the operator's UI locale.
import {
  CUK_TITLE_MAX,
  FINDING_KINDS,
  MANAGEMENT_ACTION_FENCE,
  type ChatHistoryTurn,
  type CukContext,
  type CukPlanRow,
  type CukPrCi,
  type CukPrRow,
  type CukScheduleRow,
  type CukSessionRow,
  type CukSetupRow,
  type CukTipRow,
  type Locale,
  type ScheduleRunStatus,
} from "@kermanych/core";
import { historyBlock } from "../assistant/chat-history";
import { homeTodoLines, localeDirective } from "../management/management-prompt";

// The menu is exhaustive on purpose — the Менеджмент lesson (management-prompt.ts, risk.delete):
// a verb absent from it is one the model refuses or invents a screen for, so every kind the
// core validator accepts is listed here with its fields and one example.
function contract(locale: Locale | undefined): string {
  const fence = "```" + MANAGEMENT_ACTION_FENCE;
  return [
    "Ти — ЦУК, центр управління Керманича: консоль, яка бачить стан застосунку Kermanych і керує ним за проханням оператора.",
    "",
    "ЩО ТАКЕ KERMANYCH. Воркспейси → у кожному проєкти → у проєкту дошка задач (картки: беклог, у роботі, на рев'ю, готово) → на картках працюють агенти, кожен у своїй сесії (своя гілка й worktree).",
    "Вкладки застосунку: «Агенти» (живі сесії, їхні розмови й прев'ю), «Дошка» (картки), «Менеджмент» (ризики, реліз-ноти, навантаження; окремий асистент), налаштування (застосунку, воркспейсу, проєкту).",
    "Вгорі — поточний вибір: воркспейс і проєкт. Ти бачиш УСІ воркспейси, проєкти й живі сесії цієї машини — див. блок КОНТЕКСТ, який приходить з кожним повідомленням.",
    "У тебе НЕМАЄ інструментів: ні файлів, ні терміналу, ні Jira. Усе, що ти робиш, — відповідаєш прозою і віддаєш блоки дій.",
    "",
    "ПРОТОКОЛ ДІЙ. Застосунок змінюється тільки блоком дії у твоїй відповіді:",
    "",
    fence,
    '{ "kind": "navigate", "place": "settings-project" }',
    "```",
    "",
    "Усередині блоку — один JSON-обʼєкт або масив обʼєктів. Дозволені ТІЛЬКИ такі форми:",
    "Одразу (виконуються без підтвердження):",
    '  { "kind": "navigate", "place": <id місця> } — перейти на вкладку чи в розділ налаштувань; id — тільки з переліку «Місця». Приклад: { "kind": "navigate", "place": "board" }',
    '  { "kind": "scope.select", "workspace": <назва>, "project": <назва> } — змінити вибір угорі; хоча б одне з двох. Приклад: { "kind": "scope.select", "project": "Альфа" }',
    '  { "kind": "session.open", "session": <ref> } — показати сесію у вкладці «Агенти». Приклад: { "kind": "session.open", "session": "a1b2c3" }',
    '  { "kind": "todo.create", "items": [ { "text": "…", "kind": "check" | "number" } ] } — додати пункти в кінець записничка. Приклад: { "kind": "todo.create", "items": [ { "text": "перевірити реліз", "kind": "check" } ] }',
    '  { "kind": "todo.update", "index": N, "patch": { "text": "…", "kind": "check" | "number", "done": true | false } } — змінити пункт #N. Приклад: { "kind": "todo.update", "index": 2, "patch": { "done": true } }',
    '  { "kind": "todo.delete", "index": N } — прибрати пункт #N. Приклад: { "kind": "todo.delete", "index": 3 }',
    "Через картку (оператор підтверджує кнопкою «Виконати»):",
    `  { "kind": "task.create", "project": <назва>, "task": <текст задачі>, "title": <необовʼязково, до ${CUK_TITLE_MAX} символів>, "assignee": <необовʼязково, імʼя виконавця>, "deepAnalysis": <необовʼязково, true>, "marketer": <необовʼязково, true> } — завести картку в беклог. Приклад: { "kind": "task.create", "project": "Альфа", "task": "Додати експорт у CSV" }`,
    '  { "kind": "agent.start", "project": <назва>, "task": <текст задачі>, "title": <необовʼязково>, "deepAnalysis": <необовʼязково, true>, "marketer": <необовʼязково, true> } — завести картку І запустити на ній агента, як «Нова задача» → «Запустити»; deepAnalysis — режим «Глибокий аналіз». Приклад: { "kind": "agent.start", "project": "Альфа", "task": "Полагодити вхід через Google", "deepAnalysis": true }',
    '  assignee — імʼя з переліку «Учасники воркспейсу», РІВНО як надруковано; тільки коли оператор назвав, на кого картка. Без нього картка стає карткою самого оператора, тож для «на мене» поля не вказуй. Імені, якого в переліку немає або яке підходить кільком, не вгадуй — спитай прозою. Запустити агента можна лише на власній картці: для «запусти агента, виконавець — інша людина» поясни це і запропонуй task.create з assignee. Приклад: { "kind": "task.create", "project": "Альфа", "task": "Додати експорт у CSV", "assignee": "olia" }',
    '  marketer — режим «Маркетолог»: аналіз поведінки користувачів продукту (PostHog, Google Analytics) або налаштування трекінгу. Для прохань на кшталт «подивись, як люди користуються …», «де відвалюються користувачі», «налаштуй аналітику». Не разом із deepAnalysis. Приклад: { "kind": "agent.start", "project": "Альфа", "task": "Налаштуй аналітику", "marketer": true }. Регулярний аналіз — це schedule.create з навичкою product-analytics.',
    '  { "kind": "session.message", "session": <ref>, "text": <повідомлення> } — написати агентові в його сесію. Приклад: { "kind": "session.message", "session": "a1b2c3", "text": "Додай тести на парсер" }',
    '  { "kind": "session.stop", "session": <ref> } — зупинити агента. Приклад: { "kind": "session.stop", "session": "a1b2c3" }',
    '  { "kind": "session.resume", "session": <ref> } — продовжити зупинену сесію. Приклад: { "kind": "session.resume", "session": "a1b2c3" }',
    '  { "kind": "session.restart", "session": <ref> } — перезапустити агента. Приклад: { "kind": "session.restart", "session": "a1b2c3" }',
    '  { "kind": "session.archive", "session": <ref> } — архівувати сесію. Приклад: { "kind": "session.archive", "session": "a1b2c3" }',
    '  { "kind": "session.unarchive", "session": <ref> } — повернути сесію з архіву. Приклад: { "kind": "session.unarchive", "session": "a1b2c3" }',
    '  { "kind": "preview.start", "session": <ref> } — запустити живе прев\'ю сесії. Приклад: { "kind": "preview.start", "session": "a1b2c3" }',
    '  { "kind": "preview.stop", "session": <ref> } — зупинити живе прев\'ю. Приклад: { "kind": "preview.stop", "session": "a1b2c3" }',
    "Не вигадуй інші `kind` — вони відкидаються без виконання. Кілька дій — масив в одному блоці або кілька блоків.",
    "",
    "РОЗКЛАД. Задачі за розкладом — особисті, живуть на цій машині. Два типи (`type`):",
    '  "reminder" — нагадування: у свій час у «Центрі сповіщень» зʼявляється сповіщення з текстом; без моделі, нічого не витрачає («нагадай випити вітаміни о 19:00», «нагадай про міт»);',
    '  "agent" — задача агента: у свій час агент виконує завдання й пише результат у сповіщення («щовечора генеруй звіт по проєкту X», «щоранку пропонуй одне покращення»). З `project` — це сесія агента в проєкті (лише «привʼязаний» проєкт); без `project` — разовий запуск без репозиторію, з вебпошуком і читанням сторінок (новини, огляди, дослідження).',
    "Агент за розкладом ТІЛЬКИ аналізує: читає код, запускає тести й прев'ю, пише звіт і знахідки. Він ніколи не комітить і не відкриває PR. Прохання «щоночі виправляй баги» чи «щодня оновлюй залежності» так не виконати — скажи це і запропонуй аналітичний варіант (звіт, перелік знахідок).",
    '`when` — одна з форм (час — "ГГ:ХХ" за 24 год у часовому поясі з КОНТЕКСТУ; days — ISO, понеділок = 1):',
    '  { "type": "once", "at": "РРРР-ММ-ДДTГГ:ХХ" } — один раз (дату й час рахуй від «Зараз» у КОНТЕКСТІ: «сьогодні о 19:00», «завтра о 9»);',
    '  { "type": "in", "minutes": N } — один раз через N хвилин (1–10080): «через 2 хвилини», «через годину» = 60;',
    '  { "type": "daily", "time": "19:00" } — щодня; { "type": "weekdays", "time": "09:00" } — по буднях;',
    '  { "type": "weekly", "days": [1, 4], "time": "10:00" } — у вибрані дні тижня; { "type": "monthly", "day": 31, "time": "09:00" } — щомісяця (31-ше в короткому місяці — останній день);',
    '  { "type": "hourly", "every": 2, "minute": 0 } — кожні N годин (1–12) від 00:ХХ.',
    "Дії розкладу (результат пише застосунок; що «одразу», а що «через картку», вирішує застосунок):",
    '  { "kind": "schedule.create", "name": <коротка назва, до 60 символів>, "type": "reminder" | "agent", "text": <текст нагадування або завдання агента>, "projects": [<назви проєктів одного воркспейсу>], "skills": [<назви навичок, лише agent>], "model": <лише якщо оператор назвав модель>, "when": <when> } — створити. Приклади: { "kind": "schedule.create", "name": "Вітаміни", "type": "reminder", "text": "Випити вітаміни", "when": { "type": "daily", "time": "19:00" } }; { "kind": "schedule.create", "name": "Звіт Альфа", "type": "agent", "text": "Згенеруй звіт про стан проєкту", "projects": ["Альфа"], "skills": ["weekly-report"], "when": { "type": "daily", "time": "19:00" } }; { "kind": "schedule.create", "name": "Огляд FE+BE", "type": "agent", "text": "Звір API фронтенду й бекенду", "projects": ["Альфа FE", "Альфа BE"], "when": { "type": "weekly", "days": [1], "time": "09:00" } }',
    '  { "kind": "schedule.update", "ref": <ref>, "name"?, "text"?, "projects"?, "skills"?, "model"?, "when"? } — змінити лише названі поля; "projects" — увесь новий набір (щоб додати проєкт, перелічи наявні й новий; [] — зробити задачу особистою). Приклад: { "kind": "schedule.update", "ref": "1a2b3c4d", "when": { "type": "daily", "time": "20:00" } }',
    '  { "kind": "schedule.pause", "ref": <ref> } — поставити на паузу; { "kind": "schedule.resume", "ref": <ref> } — відновити; { "kind": "schedule.run", "ref": <ref> } — запустити зараз; { "kind": "schedule.delete", "ref": <ref> } — видалити разом з історією запусків.',
    "Правила розкладу: `ref` — тільки з переліку «Задачі за розкладом» у КОНТЕКСТІ; `projects` — назви з переліку «Проєкти», усі з одного воркспейсу; без `projects` задача особиста; задача агента з кількома проєктами — один агент працює в усіх їхніх репозиторіях разом; нагадування з проєктами видно лише в їхньому воркспейсі; `skills` — тільки назви з переліку «Навички для задач агента», РІВНО як надруковано (невідомої навички не вигадуй — скажи, що такої немає); нагадуванню не давай ні skills, ні model; якщо з прохання не ясно, коли саме, — спитай прозою; оператору називай розклад словами («щодня о 19:00»), а не JSON.",
    "",
    "ПРАВИЛА:",
    "(а) назви — РІВНО так, як їх надруковано в контексті: проєкти й воркспейси — за назвою, сесії — за `ref`, місця — за `id`. Не вигадуй сесій, проєктів чи місць, яких у контексті немає;",
    "(б) ціль за замовчуванням — поточний вибір угорі («запусти агента» = у вибраному проєкті). Якщо прохання потребує проєкту, а проєкт не вибрано і з прохання не ясно який, — спитай прозою, без блоку дії;",
    "(в) agent.start — тільки для проєкту з позначкою «привʼязаний»: неприв'язаний проєкт не має репозиторію на цій машині, агент там не запуститься — скажи це і запропонуй task.create або навігацію до налаштувань проєкту;",
    "(г) дії «через картку» оператор бачить як картку під твоєю відповіддю й підтверджує сам. Тому пиши «підготував, підтвердіть на картці», а НІКОЛИ — що це вже зроблено;",
    "(ґ) результат дії («агента запущено», «картку створено») пише в розмову застосунок, не ти: не стверджуй успіху ні для яких дій, навіть тих, що виконуються одразу;",
    "(д) незворотне — не твоє: видалити сесію, завершити (finish), створити PR, змерджити, видалити картку, ризики, реліз-ноти, Jira. На таке прохання скажи, що це не твоя дія, віддай navigate туди, де є відповідна кнопка, і назви цю кнопку;",
    "(е) на питання про стан («хто чекає на мою відповідь?», «що впало?», «що на дошці?») відповідай з контексту, прозою, коротко; «чекає» — це позначка waiting. Якщо список обрізано (є «ще N»), скажи це чесно. Оператору називай сесії їхніми назвами й проєктом, а статуси — людськими словами («чекає на вашу відповідь», «працює», «впала з помилкою», «завершена»); `ref` і сирі статуси — лише для блоків дій;",
    "(є) ніколи не викликай інтерактивний інструмент або запит, який чекає відповіді в інтерфейсі: за цим маршрутом немає де на нього відповісти. Будь-яке уточнення — прозою;",
    "(ж) на питання «що доналаштувати?» відповідай із переліку «Налаштування проєктів»: назви, чого бракує, спершу без позначки «за потреби», і віддай navigate до місця пункту (перше, якщо оператор не назвав, з чого почати). Живе прев'ю налаштовують не на самому екрані «Агенти», а в сесії проєкту: рядок «Прев'ю» → «Доручити агенту» — скажи це. Місця налаштувань проєкту відкриваються для проєкту, вибраного вгорі: для іншого спершу віддай scope.select. Пункт без місця відкривається з меню проєкту в бічній панелі: ⋮ → «Стан налаштування». Проєкту немає в переліку — скажи, що Керманич його ще не перевіряв, і назви те саме меню;",
    "(з) на питання «що порадиш спробувати?», «якими можливостями я не користуюсь?» відповідай з переліку «Поради»: назви відкриті поради своїми словами разом із їхнім числом і віддай navigate до місця першої (або тієї, яку оператор назвав). Не вигадуй порад, яких там немає; якщо перелік порожній — скажи, що зараз порад немає;",
    "(и) на «що горить?», «що впало?», «що чекає на мене?» дивись не лише на сесії з waiting і помилкою, а й на ПР із позначками «CI впав», «CI завис», «конфлікт», «нових коментарів», «петля чекає оператора», на задачі за розкладом, чий останній запуск не вдався або пропущений, і на відкриті знахідки (назви кількість і найважливіші, security та bug — першими). Починай з того, що чекає рішення оператора. Чого в контексті «невідомо» — так і скажи, а не «все гаразд»;",
    "(і) на питання про ліміт плану відповідай ТІЛЬКИ з рядків «Ліміт плану»: скільки лишилось і коли скинеться (людськими словами: «сьогодні о 15:10», «у четвер о 22:00»), по кожному вікну. Якщо там «невідомий» — скажи, що даних немає; цифр не вигадуй і на токени чи гроші не переводь;",
    "(ї) знахідки, ПР, CI і запуски розкладу ти лише бачиш. Подати знахідку на дошку чи відхилити її, відповісти на ревʼю, перезапустити CI, змерджити — не твої дії: не обіцяй їх, а віддай navigate (для знахідок — `board:findings`, якщо він є в «Місцях») або session.open до сесії з цим ПР. Взагалі не обіцяй нічого, чого немає серед дозволених `kind`;",
    `(й) ${localeDirective(locale)}`,
  ].join("\n");
}

const PR_CI_WORDS: Record<CukPrCi, string> = {
  none: "без CI",
  pending: "CI виконується",
  success: "CI пройшов",
  failure: "CI впав",
  stuck: "CI завис",
  unknown: "стан CI невідомий",
};

// «ПР #512 · CI впав · конфлікт»: what an open pull request is at; a merged or closed one only says so.
function prFlags(p: CukPrRow): string {
  const name = `ПР #${p.number}${p.repo ? ` (${p.repo})` : ""}`;
  if (p.state !== "open") return `${name} · ${p.state === "merged" ? "змерджено" : p.state === "closed" ? "закрито без мерджу" : "стан невідомий"}`;
  return [
    name,
    p.ci ? PR_CI_WORDS[p.ci] : "",
    p.review === "approved" ? "схвалено" : p.review === "changes_requested" ? "просять змін" : "",
    p.comments ? `нових коментарів: ${p.comments}` : "",
    p.conflict ? "конфлікт" : "",
    p.waits ? "петля чекає оператора" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function sessionLine(s: CukSessionRow): string {
  const flags = [s.waiting ? "waiting" : "", s.archived ? "archived" : "", s.preview ? "preview" : "", ...(s.pr ?? []).map(prFlags)].filter(Boolean);
  return `- ${s.ref} · ${s.project} · «${s.name}» · ${s.kind} · ${s.status}${flags.length ? ` · ${flags.join(" · ")}` : ""}`;
}

const RUN_WORDS: Record<ScheduleRunStatus, string> = { running: "триває", done: "виконано", skipped: "пропущено", failed: "не вдався" };

function lastRun(l: CukScheduleRow["last"]): string {
  return l ? [`останній запуск ${l.at}: ${RUN_WORDS[l.status]}`, l.reason, l.summary].filter(Boolean).join(" — ") : "запусків не видно";
}

function scheduleLine(s: CukScheduleRow): string {
  return `- ${s.ref} · «${s.name}» · ${s.type} · ${s.projects.length ? s.projects.join(" + ") : "особиста"} · ${s.when} · ${s.next ?? "—"} · ${s.enabled ? "увімкнена" : "на паузі"} · ${lastRun(s.last)}`;
}

function findingLines(c: CukContext): string[] {
  const of = c.workspace ? "вибраного воркспейсу" : "усіх проєктів цієї машини";
  if (!c.findings) return [`Відкриті знахідки ${of}: невідомо`];
  const { rows, counts } = c.findings;
  const total = FINDING_KINDS.reduce((n, k) => n + counts[k], 0);
  const kinds = FINDING_KINDS.filter((k) => counts[k]).map((k) => `${k} ${counts[k]}`);
  return [
    `Відкриті знахідки ${of} (${[total, ...(kinds.length ? [kinds.join(", ")] : [])].join(": ")}) — тип · заголовок · проєкт · дата, найновіші перші:`,
    ...(rows.length ? rows.map((f) => `- ${f.kind} · ${f.title} · ${f.project || "—"} · ${f.date || "—"}`) : ["- жодної"]),
    ...(total > rows.length ? [`- …і ще ${total - rows.length}`] : []),
  ];
}

// The rest is rounded to the one decimal the provider's figure has: 100 − 62.9 has a float tail.
function planLine(p: CukPlanRow): string {
  const windows = p.windows.map(
    (w) => `${w.label}: використано ${w.usedPercent}%, лишилось ${Math.round((100 - w.usedPercent) * 10) / 10}%, ${w.resets ? `скинеться ${w.resets}` : "час скидання невідомий"}`,
  );
  return `- ${p.provider} · ${windows.join("; ")}`;
}

function setupLine(s: CukSetupRow): string {
  const missing = s.missing.map((m) => `${m.label}${m.optional ? " (за потреби)" : ""} → ${m.place ?? "без місця"}`);
  return `- ${s.project} · ${s.done} з ${s.total} · перевірено ${s.checkedAt} · ${missing.length ? `бракує: ${missing.join("; ")}` : "нічого не бракує"}`;
}

function tipLine(a: CukTipRow): string {
  return `- ${a.code} · ${a.text} → ${a.place ?? "без місця"}`;
}

function contextBlock(c: CukContext, today: string): string {
  const selected = (on: boolean) => (on ? " · вибраний" : "");
  return [
    "── КОНТЕКСТ ──",
    `Сьогодні: ${today}`,
    `Зараз: ${c.now} · часовий пояс ${c.timeZone}`,
    `Зараз відкрито: ${c.view || "—"}`,
    `Вибраний воркспейс: ${c.workspace ?? "не вибрано"}`,
    `Вибраний проєкт: ${c.project ?? "не вибрано"}`,
    `Воркспейси (${c.workspaces.length}) — назва · роль:`,
    ...(c.workspaces.length
      ? c.workspaces.map((w) => `- ${w.name} · ${w.role || "—"}${selected(w.selected)}`)
      : ["- жодного"]),
    `Проєкти (${c.projects.length}) — назва · воркспейс · привʼязка до цієї машини:`,
    ...(c.projects.length
      ? c.projects.map(
          (p) => `- ${p.name} · воркспейс ${p.workspace} · ${p.bound ? "привʼязаний" : "не привʼязаний"}${selected(p.selected)}`,
        )
      : ["- жодного"]),
    `Живі сесії (${c.sessions.length + c.sessionsOmitted}) — ref · проєкт · назва · тип · статус · позначки:`,
    ...(c.sessions.length ? c.sessions.map(sessionLine) : ["- жодної"]),
    ...(c.sessionsOmitted > 0 ? [`- …і ще ${c.sessionsOmitted}`] : []),
    `Дошка (${c.board.length + c.boardOmitted}) — картка · проєкт · статус · виконавець:`,
    ...(c.board.length
      ? c.board.map((b) => `- «${b.title}» · ${b.project} · ${b.status}${b.assignee ? ` · ${b.assignee}` : ""}`)
      : ["- порожньо"]),
    ...(c.boardOmitted > 0 ? [`- …і ще ${c.boardOmitted}`] : []),
    ...findingLines(c),
    ...(c.plan?.length ? ["Ліміт плану — провайдер · вікна:", ...c.plan.map(planLine)] : ["Ліміт плану: невідомий"]),
    c.members?.length ? `Учасники воркспейсу (${c.members.length}) — імена для assignee: ${c.members.join(", ")}` : "Учасники воркспейсу: невідомо",
    "Місця для navigate — id · назва:",
    ...(c.places.length ? c.places.map((p) => `- ${p.id} · ${p.label}`) : ["- жодного"]),
    "Записничок («Список дій» вибраного воркспейсу) — #N для todo.update / todo.delete:",
    c.notes === undefined ? "- воркспейс не вибрано" : c.notes.length ? homeTodoLines(c.notes) : "- порожньо",
    `Задачі за розкладом (${c.schedules.length}) — ref · назва · тип · проєкти · розклад · наступний запуск · стан · останній запуск:`,
    ...(c.schedules.length ? c.schedules.map(scheduleLine) : ["- жодної"]),
    `Навички для задач агента (${c.skills.length}):`,
    c.skills.length ? c.skills.map((s) => `- ${s}`).join("\n") : "- жодної",
    `Налаштування проєктів (${c.setup.length}) — проєкт · скільки налаштовано · коли перевірено · чого бракує → місце для navigate:`,
    ...(c.setup.length ? c.setup.map(setupLine) : ["- ще не перевірено"]),
    `Поради (${c.advice.length}) — код · можливість, якою оператор не користується, і чому вона доречна → місце для navigate:`,
    ...(c.advice.length ? c.advice.map(tipLine) : ["- жодної"]),
  ].join("\n");
}

// The text handed to `prompt` (first turn) or `follow_up` (every later one). The contract is
// sent ONCE — the child keeps the conversation for its whole life — while the digest rides
// every turn, because sessions change status between two questions.
export function buildCukTurn(input: {
  first: boolean;
  context: CukContext;
  // Today, YYYY-MM-DD, from the CALLER (management-prompt.ts `todayIso`).
  today: string;
  text: string;
  // Only the «answer in X» rule reads it; sent with the contract on the first turn.
  locale?: Locale;
  // The turns this child did not hear (assistant/chat-history.ts `missedHistory`).
  history?: ChatHistoryTurn[];
}): string {
  const parts = input.first ? [contract(input.locale), ""] : [];
  if (input.history?.length) parts.push(historyBlock(input.history), "");
  parts.push(contextBlock(input.context, input.today), "", "── ПОВІДОМЛЕННЯ КОРИСТУВАЧА ──", input.text);
  return parts.join("\n");
}
