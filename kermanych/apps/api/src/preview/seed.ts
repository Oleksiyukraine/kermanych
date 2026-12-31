// apps/api/src/preview/seed.ts
import { randomUUID } from "node:crypto";
import type { RegistryService } from "../registry/registry.service";
import type { FindingReport, ReviewCheck, SessionStatus, Usage } from "@kermanych/core";

// Demo data for a Kermanych-on-Kermanych preview. The previewed api boots on a fresh,
// isolated DB (KERMANYCH_DB in the repository's .kermanych/preview.json), so without this the
// board comes up empty and there's nothing to eyeball. seedDemo fills the registry with INERT
// rows — no git, no omp, no cloud: projects point at an unreachable
// localRepoPath and use synthetic UUIDs that exist on no Supabase project — covering
// every status, the archived filter and the discussion/review branches that hang off an
// agent, so the board, status dots, branch tags, fork elbows and the project switcher all
// render. Idempotent: it only touches an empty registry, so a persistent preview DB never
// accumulates duplicates.
type Demo = {
  name: string;
  branch: string;
  status: SessionStatus;
  worktree?: boolean; // default true; false = in-place (carries a baseBranch)
  archived?: boolean;
  baseBranch?: string;
  model?: string;
  // Lifetime accounting, as the supervisor would have counted it. Omitted on purpose for
  // one row: an agent whose turns were never counted must render no figure at all.
  usage?: Usage;
  // A «Глибокий аналіз» agent, so the preview shows the mark its card and header carry.
  deepAnalysis?: boolean;
  // A «Маркетолог» agent, so the preview shows its chart mark.
  marketer?: boolean;
  // A «Розбір знахідок» session: no «Зміни», «Документація» or «QA», and its verdicts on the findings below.
  findingsTriage?: boolean;
  // A «Синергія» session, so the Синергія page has an entry to list.
  synergy?: { page?: string };
  // Branches forked off this agent's conversation, as branchSession/reviewSession make
  // them: no worktree, no branch of their own, and a name carrying the parent's. Seeded so
  // the board's one-level tree — the fork cards and their elbow — has something to draw.
  forks?: Fork[];
  // «Пауза на ліміті»: the pause of a `paused_limit` row, the reset this many minutes from now.
  limitPauseInMin?: number;
  // A «Посіпака» run that stopped on «потрібне рішення» with this reason, so the preview shows the
  // mark and its «Продовжити зі мною» / «Глибокий аналіз» actions.
  minionDecision?: string;
  // The agent ended its turn on this question in plain text (docs/specs/2026-12-29-awaiting-reply.md).
  awaitingReply?: string;
  // «Перевірка перед ПР» (docs/specs/2026-12-22-agent-team-workflow.md): how «Ревізор»'s check of
  // the branch ended, so the preview shows the «Перевірка» stage, its findings and the «Сесія»
  // row. Its reviewer is the row's `review` fork when it has one.
  check?: Pick<ReviewCheck, "trigger" | "state" | "findings"> & Partial<Pick<ReviewCheck, "verdict" | "reason" | "notChecked">>;
};

type Fork = {
  kind: "discussion" | "review";
  status: SessionStatus;
  model?: string;
  usage?: Usage;
};

export function seedDemo(registry: RegistryService): void {
  if (registry.listProjects().length > 0) return; // already populated — never duplicate

  const acme = registry.upsertProject({ id: randomUUID(), name: "Acme Web", localRepoPath: "/tmp/kermanych-demo/acme-web" });
  const kmq = registry.upsertProject({ id: randomUUID(), name: "Kermanych", localRepoPath: "/tmp/kermanych-demo/kermanych" });

  const seed = (projectId: string, d: Demo) => {
    const s = registry.createSession({
      projectId,
      name: d.name,
      task: d.name,
      // Unreachable path: opening the session shows the dormant notice, and a resume/create
      // attempt fails fast with a toast instead of spawning omp or touching disk.
      worktreePath: d.worktree === false ? "" : `/tmp/kermanych-demo/wt/${d.branch.replace(/\//g, "-")}`,
      branch: d.branch,
      status: d.status,
      worktree: d.worktree ?? true,
      baseBranch: d.baseBranch,
      model: d.model,
      ...(d.deepAnalysis ? { deepAnalysis: true } : {}),
      ...(d.marketer ? { marketer: true } : {}),
      ...(d.findingsTriage ? { findingsTriage: true } : {}),
      ...(d.synergy ? { synergy: d.synergy } : {}),
    });
    if (d.archived) registry.updateSession(s.id, { archived: true });
    if (d.minionDecision) registry.updateSession(s.id, { minion: true, minionResult: { outcome: "needs_decision", reason: d.minionDecision } });
    if (d.limitPauseInMin !== undefined)
      registry.setLimitPause(s.id, { resumeAt: new Date(Date.now() + d.limitPauseInMin * 60_000).toISOString(), pausedAt: new Date().toISOString() });
    if (d.awaitingReply) registry.setAwaitingReply(s.id, { text: d.awaitingReply, since: new Date().toISOString() });
    if (d.usage) registry.addUsage(s.id, d.usage);
    // A session that was counted a turn is one omp/claude actually ran, so it would carry a
    // provider-side session id (persisted from the first turn's get_state). Seed one for those
    // rows so the Сесія tab's «ID сесії» is demonstrable in the preview; the uncounted row keeps
    // none, so its «ще немає» empty state shows too.
    if (d.usage) registry.updateSession(s.id, { ompSessionId: randomUUID() });
    for (const f of d.forks ?? []) {
      const child = registry.createSession({
        projectId,
        name: `${f.kind === "review" ? "ревізія" : "гілка"}: ${d.name}`,
        task: f.kind === "review" ? d.name : "",
        worktreePath: "",
        branch: "",
        worktree: false,
        status: f.status,
        kind: f.kind,
        parentSessionId: s.id,
        model: f.model,
      });
      if (f.usage) {
        registry.addUsage(child.id, f.usage);
        registry.updateSession(child.id, { ompSessionId: randomUUID() });
      }
    }
    if (d.check) {
      const reviewer = registry.listSessions(projectId).find((x) => x.parentSessionId === s.id && x.kind === "review");
      registry.saveCheck({
        id: randomUUID(),
        sessionId: s.id,
        startedAt: new Date(Date.now() - 26 * 60_000).toISOString(),
        endedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
        ...(reviewer ? { reviewerSessionId: reviewer.id } : {}),
        ...d.check,
      });
    }
    return s;
  };

  // Acme Web covers all ten statuses, both isolation modes, and one archived row.
  const acmeRows: Demo[] = [
    { name: "Оновити залежності", branch: "chore/deps", status: "queued", model: "haiku" },
    { name: "Розбір знахідок · 4", branch: "chore/findings-triage", status: "done", model: "opus-5", findingsTriage: true, usage: { input: 4_600, output: 3_100, cacheRead: 210_000, cacheWrite: 14_000, cost: 0.57 } },
    { name: "Додати онбординг", branch: "feature/onboarding", status: "thinking", model: "opus-5", usage: { input: 18_400, output: 9_200, cacheRead: 1_240_000, cacheWrite: 62_000, cost: 3.18 } },
    { name: "Виправити CSP на iframe", branch: "fix/csp-iframe", status: "tool", model: "sonnet-4.5", usage: { input: 6_100, output: 3_400, cacheRead: 214_000, cacheWrite: 18_000, cost: 0.62 } },
    { name: "Рефактор стора", branch: "refactoring/store", status: "waiting_input", model: "opus-5", deepAnalysis: true, usage: { input: 9_800, output: 4_100, cacheRead: 480_000, cacheWrite: 27_000, cost: 1.41 }, forks: [{ kind: "discussion", status: "done", model: "opus-5", usage: { input: 2_100, output: 1_300, cacheRead: 88_000, cacheWrite: 0, cost: 0.21 } }] },
    {
      name: "Темна тема", branch: "feature/dark-theme", status: "done", model: "sonnet-4.5", usage: { input: 3_200, output: 1_900, cacheRead: 96_000, cacheWrite: 8_400, cost: 0.28 },
      forks: [{ kind: "discussion", status: "thinking", model: "haiku", usage: { input: 410, output: 180, cacheRead: 6_200, cacheWrite: 0, cost: 0.004 } }, { kind: "review", status: "done", model: "opus-5", usage: { input: 7_400, output: 2_900, cacheRead: 132_000, cacheWrite: 9_600, cost: 0.88 } }],
      // The operator's own ⚖, which left a blocker open: the stage is ✗ and offers «Передати незакрите виконавцю».
      check: {
        trigger: "manual",
        state: "unresolved",
        verdict: "needs_changes",
        findings: [
          { id: 1, severity: "blocker", path: "src/theme/toggle.ts", line: 24, title: "Перемикач теми не зберігає вибір: після перезавантаження тема знову світла", why: "Користувач щоразу перемикає тему заново — вимога «памʼятати вибір» не виконана.", evidence: "src/theme/toggle.ts:24 пише в `sessionStorage`, а src/theme/boot.ts:9 читає з `localStorage`.", confidence: "high", resolution: "not_fixed", note: "src/theme/toggle.ts:24 і далі пише в `sessionStorage`." },
          { id: 2, severity: "major", path: "src/charts/palette.ts", line: 3, title: "Графіки в темній темі малюються чорним по чорному", why: "На дашборді в темній темі не видно жодної лінії.", evidence: "src/charts/palette.ts:3 — сталі кольори, src/charts/line.tsx:41 не читає тему.", confidence: "medium", resolution: "fixed", note: "src/charts/palette.ts:3 тепер бере кольори з токенів теми." },
          { id: 3, severity: "minor", path: "src/theme/toggle.ts", line: 12, title: "Зайвий `console.log` у перемикачі теми", why: "Шум у консолі на кожен клік.", evidence: "src/theme/toggle.ts:12", confidence: "high", answer: "fixed", answerNote: "прибрано з src/theme/toggle.ts:12" },
          { id: 4, severity: "minor", path: "src/theme/boot.ts", line: 9, title: "Тема застосовується після першого кадру, тож сторінка блимає світлим", why: "На кожному завантаженні в темній темі видно білий спалах.", evidence: "src/theme/boot.ts:9 викликається після монтування застосунку.", confidence: "medium", answer: "left", answerNote: "потрібен скрипт у index.html — це більше за саму задачу." },
        ],
      },
    },
    {
      name: "Пагінація списку", branch: "feature/pagination", status: "in_review", model: "sonnet-4.5", usage: { input: 4_700, output: 2_200, cacheRead: 118_000, cacheWrite: 6_900, cost: 0.34 },
      // Checked before its PR: one finding fixed, one the reviewer withdrew after the agent's evidence.
      check: {
        trigger: "pr",
        state: "passed",
        verdict: "needs_changes",
        findings: [
          { id: 1, severity: "major", path: "src/list/paginate.ts", line: 31, title: "При рівно 20 рядках зникає кнопка «Далі»", why: "Другу сторінку не відкрити, коли рядків рівно стільки, скільки на сторінці.", evidence: "src/list/paginate.ts:31 рахує сторінки через `Math.floor`.", confidence: "high", resolution: "fixed", note: "src/list/paginate.ts:31 рахує через `Math.ceil`; тест src/list/paginate.test.ts:18 покриває межу." },
          { id: 2, severity: "major", path: "src/list/list.tsx", line: 57, title: "Запит сторінки повторюється на кожен рендер", why: "Список смикає API кілька разів на одне гортання.", evidence: "src/list/list.tsx:57 — ефект без залежностей.", confidence: "low", resolution: "dispute_accepted", note: "Агент має рацію: src/list/list.tsx:55 мемоізує ключ запиту, повтору немає." },
        ],
      },
    },
    { name: "Ліміт запитів до API", branch: "fix/api-rate-limit", status: "in_review", model: "opus-5", minionDecision: "Потрібно вирішити, чи міняти публічну схему відповіді: ліміт вимагає нового поля `retryAfter`. План: S1 — заголовок `Retry-After` без зміни схеми; S2 — поле в тілі відповіді.", usage: { input: 5_900, output: 2_600, cacheRead: 160_000, cacheWrite: 8_000, cost: 0.47 } },
    { name: "Аналітика онбордингу", branch: "feature/onboarding-analytics", status: "waiting_input", model: "opus-5", marketer: true, usage: { input: 5_200, output: 2_300, cacheRead: 140_000, cacheWrite: 9_000, cost: 0.52 } },
    { name: "Звіт по продажах", branch: "feature/sales-report", status: "paused_limit", limitPauseInMin: 47, model: "opus-5", usage: { input: 8_300, output: 3_900, cacheRead: 410_000, cacheWrite: 22_000, cost: 1.12 } },
    { name: "Кеш API", branch: "feature/api-cache", status: "error", model: "haiku", usage: { input: 740, output: 210, cacheRead: 12_000, cacheWrite: 0, cost: 0.003 } },
    { name: "Хотфікс продакшена", branch: "fix/prod-hotfix", status: "stopped", worktree: false, baseBranch: "main", model: "sonnet-4.5", usage: { input: 1_100, output: 520, cacheRead: 34_000, cacheWrite: 2_100, cost: 0.11 } },
    { name: "Міграція БД", branch: "feature/db-migration", status: "conflict", model: "opus-5", usage: { input: 12_600, output: 5_800, cacheRead: 720_000, cacheWrite: 41_000, cost: 2.07 } },
    { name: "Логотип у хедері", branch: "feature/header-logo", status: "merged", model: "haiku", usage: { input: 620, output: 240, cacheRead: 9_100, cacheWrite: 0, cost: 0.02 } },
    { name: "Стара фіча", branch: "feature/legacy", status: "done", archived: true, model: "sonnet-4.5", usage: { input: 2_400, output: 800, cacheRead: 51_000, cacheWrite: 3_300, cost: 0.19 } },
    { name: "Синергія: /users/42", branch: "synergy/users-42", status: "done", model: "sonnet-5.5", synergy: { page: "/users/42" }, usage: { input: 900, output: 400, cacheRead: 30_000, cacheWrite: 2_000, cost: 0.05 } },
  ];
  const acmeIds = new Map(acmeRows.map((r) => [r.name, seed(acme.id, r).id]));

  // «Знахідки» on sessions the operator no longer opens — a merged one, an archived one — so the
  // board's «Знахідки» tab has open, filed and dismissed rows, and one problem seen twice.
  const merged = acmeIds.get("Логотип у хедері")!;
  const legacy = acmeIds.get("Стара фіча")!;
  const theme = acmeIds.get("Темна тема")!;
  const leak = registry.addFinding(merged, {
    title: "Токен сесії потрапляє в логи запитів",
    kind: "security",
    context: "Middleware логування пише заголовок Authorization повністю, тож токен лишається у файлах логів.",
    evidence: ["src/server/log-requests.ts:18"],
    acceptanceCriteria: ["Заголовок Authorization у логах замасковано"],
    suggestedFix: "Маскувати чутливі заголовки перед записом.",
  });
  registry.addFindingSighting(leak.id, legacy, ["src/server/log-requests.ts:18", "logs/app.log містить «Bearer eyJ…»"]);
  registry.addFinding(merged, {
    title: "Дата в таблиці замовлень залежить від локалі машини",
    kind: "bug",
    context: "Тест очікує «Oct 19, 2026», а на машині з uk-UA бачить «19 жовт. 2026 р.».",
    evidence: ["src/orders/orders-table.test.tsx:42"],
    acceptanceCriteria: ["Тест проходить за будь-якої локалі машини"],
  });
  registry.addFinding(legacy, {
    title: "README описує команду deploy, якої немає в package.json",
    kind: "docs",
    context: "Розділ «Розгортання» радить `pnpm deploy`, але такого скрипта немає.",
    evidence: ["README.md:88", "package.json:5"],
    acceptanceCriteria: ["README називає наявну команду розгортання"],
  });
  const filed = registry.addFinding(theme, {
    title: "Кольори графіків не мають темного варіанта",
    kind: "tech-debt",
    context: "Палітра графіків задана сталими кольорами, тож у темній темі лінії зливаються з фоном.",
    evidence: ["src/charts/palette.ts:3"],
    acceptanceCriteria: ["Графіки читаються в обох темах"],
  });
  registry.resolveFinding(theme, filed.id, { status: "filed", target: { kind: "jira", key: "ACME-214", url: "https://acme.atlassian.net/browse/ACME-214" } });
  const dropped = registry.addFinding(theme, {
    title: "Зайвий console.log у перемикачі теми",
    kind: "tech-debt",
    context: "Перемикач теми пише в консоль при кожному кліку.",
    evidence: ["src/theme/toggle.ts:12"],
    acceptanceCriteria: ["Перемикач нічого не пише в консоль"],
  });
  registry.resolveFinding(theme, dropped.id, { status: "dismissed" });
  // A finding filed as a board card that «Посіпака» already took: its row shows the base check.
  const paged = registry.addFinding(acmeIds.get("Пагінація списку")!, {
    title: "Пагінація губить останню сторінку при 20 рядках",
    kind: "bug",
    context: "Коли рядків рівно 20, кнопка «Далі» зникає, і другу сторінку не відкрити.",
    evidence: ["src/list/paginate.ts:31"],
    acceptanceCriteria: ["При 20 рядках друга сторінка відкривається"],
  });
  registry.resolveFinding(paged.sessionId, paged.id, { status: "filed", target: { kind: "board", taskId: randomUUID() } });
  registry.setFindingBaseCheck(paged.id, {
    at: new Date().toISOString(),
    paths: ["src/list/paginate.ts"],
    commits: [{ sha: "4f1c2a9e7b3d5f60a1b2c3d4e5f60718293a4b5c", subject: "fix(list): count pages with ceil", at: new Date().toISOString() }],
  });
  // The same problem reported again by another session, still open: its row reads «схожу подано».
  registry.addFinding(merged, {
    title: "Пагінація: остання сторінка зникає при 20 рядках",
    kind: "bug",
    context: "При 20 рядках кнопки «Далі» немає, тож друга сторінка недосяжна.",
    evidence: ["src/list/paginate.ts:31"],
    acceptanceCriteria: ["Друга сторінка відкривається при 20 рядках"],
  });

  // What became of findings whose card is done (docs/specs/2026-12-31-findings-resolve-on-merge.md):
  // fixed by a merged PR, closed by «Посіпака» as no longer relevant, and one that came back.
  const overCard = (sessionId: string, report: FindingReport, by: { prs: string[] } | { notNeeded: string }) => {
    const f = registry.addFinding(sessionId, report);
    const taskId = randomUUID();
    registry.resolveFinding(sessionId, f.id, { status: "filed", target: { kind: "board", taskId } });
    registry.resolveFindingsOfTask(taskId, by);
    return f.id;
  };
  overCard(legacy, {
    title: "Пошук не екранує спецсимволи в запиті",
    kind: "bug",
    context: "Запит «50%» шукає все: `%` іде в LIKE без екранування.",
    evidence: ["src/search/query.ts:22"],
    acceptanceCriteria: ["Запит «50%» знаходить лише рядки з «50%»"],
  }, { prs: ["https://github.com/acme/web/pull/207"] });
  overCard(legacy, {
    title: "Дубль стилів кнопки в модалці видалення",
    kind: "tech-debt",
    context: "Модалка має власну копію стилів кнопки.",
    evidence: ["src/modals/delete.scss:9"],
    acceptanceCriteria: ["Модалка бере спільну кнопку"],
  }, { notNeeded: "Модалку переписано на спільну кнопку раніше: src/modals/delete.tsx:14 імпортує `Button`, файлу delete.scss на базовій гілці вже немає." });
  const back = overCard(legacy, {
    title: "Кошик губить товар після оновлення сторінки",
    kind: "bug",
    context: "Після F5 останній доданий товар зникає з кошика.",
    evidence: ["src/cart/store.ts:48"],
    acceptanceCriteria: ["Кошик однаковий до й після оновлення сторінки"],
  }, { prs: ["https://github.com/acme/web/pull/198"] });
  registry.addFindingSighting(back, merged, ["src/cart/store.ts:61 — persist() не чекає на запис"]);

  // «Розбір знахідок» (docs/specs/2026-12-30-findings-triage.md): what a triage left behind — a bug
  // fixed meanwhile and one whose code is gone, both waiting for the operator, one fixed in part, and a
  // vulnerability that is still there.
  const triage = { at: new Date(Date.now() - 26 * 3_600_000).toISOString(), sessionId: acmeIds.get("Розбір знахідок · 4")!, sha: "9b2e4d7c1f0a3658e7d4c2b1a09f8e7d6c5b4a39" };
  const fixedBug = registry.addFinding(legacy, {
    title: "Форма входу губить введену пошту після помилки",
    kind: "bug",
    context: "Після невдалого входу поле пошти порожнє, і її вводять знову.",
    evidence: ["src/login/form.tsx:41"],
    acceptanceCriteria: ["Після помилки пошта лишається в полі"],
  });
  registry.setFindingTriage(fixedBug.id, {
    ...triage,
    verdict: "fixed",
    evidence: ["src/login/form.tsx:52 — onError більше не викликає reset()", "src/login/form.test.tsx:88 — тест на збережену пошту"],
    recheck: "Критерій виконано: src/login/form.tsx:52 лишає значення поля, reset() викликається лише після успіху.",
  });
  const goneCode = registry.addFinding(merged, {
    title: "Старий експорт у XLS падає на порожньому списку",
    kind: "tech-debt",
    context: "`exportXls` ділить на нуль, коли рядків немає.",
    evidence: ["src/export/xls.ts:17"],
    acceptanceCriteria: ["Порожній список дає порожній файл"],
  });
  registry.setFindingTriage(goneCode.id, {
    ...triage,
    verdict: "obsolete",
    evidence: ["src/export/index.ts:4 — лишився тільки CSV"],
    recheck: "Коду `exportXls` у репозиторії немає; src/export/index.ts:4 експортує лише CSV.",
  });
  const halfFixed = registry.addFinding(merged, {
    title: "Запити каталогу йдуть без тайм-ауту",
    kind: "bug",
    context: "Коли сервер мовчить, сторінка каталогу чекає без кінця.",
    evidence: ["src/catalog/api.ts:12", "src/catalog/search.ts:30"],
    acceptanceCriteria: ["Кожен запит каталогу має тайм-аут"],
  });
  registry.setFindingTriage(halfFixed.id, { ...triage, verdict: "partial", harm: "medium", note: "Список має тайм-аут (src/catalog/api.ts:14), пошук досі без нього.", evidence: ["src/catalog/search.ts:33 — fetch без signal"] });
  registry.setFindingTriage(leak.id, { ...triage, verdict: "present", harm: "critical", evidence: ["src/server/log-requests.ts:18 — headers пишуться цілком"], question: "Токени з логів уже могли прочитати. Відкликати всі чинні токени чи лише ті, що є в logs/app.log?" });

  // «Доручення» (docs/specs/2026-12-24-agent-task-delegation.md) on «Темна тема»: one waits for the
  // decision, one runs, one is merged with the executor's report. The preview has no conversations,
  // so the cards show on the «Доручення» tab. The executors hold their cards' ids, or the service
  // would read them as deleted.
  const executor = (name: string, branch: string, status: SessionStatus, taskId: string, projectId = acme.id) => {
    const s = registry.createSession({ projectId, taskId, name, task: name, worktreePath: "", branch, status, model: "haiku", effort: "low" });
    registry.addUsage(s.id, { input: 2_100, output: 1_400, cacheRead: 64_000, cacheWrite: 4_200, cost: 0.17 });
    return s.id;
  };
  const doneTask = randomUUID();
  registry.saveDelegation({
    ...registry.addDelegation(theme, {
      title: "Винести палітру графіків у токени теми",
      text: "У `src/charts/palette.ts:3` кольори задано сталими.\n\n1. Додай токени `chart-1…chart-6` в обидві теми.\n2. `palette.ts` читає їх через `useTheme`.\n\nПеревірка: графіки на `/dashboard` читаються в обох темах.",
      projectIds: [acme.id],
      findingIds: [filed.id],
    }),
    status: "merged",
    model: "haiku",
    effort: "low",
    taskId: doneTask,
    executorId: executor("Винести палітру графіків у токени теми", "feature/chart-tokens", "merged", doneTask),
    report: { summary: "Палітру винесено в токени `chart-1…chart-6`, `src/charts/palette.ts` бере їх із теми.", deviations: "Додано сьомий токен `chart-grid`: лінії сітки теж були сталими.", from: "report" },
    pulls: [{ projectId: acme.id, state: "merged", number: 212, url: "https://github.com/acme/web/pull/212" }],
    endedAt: new Date(Date.now() - 40 * 60_000).toISOString(),
    deliveredAt: new Date(Date.now() - 39 * 60_000).toISOString(),
  });
  const runningTask = randomUUID();
  registry.saveDelegation({
    ...registry.addDelegation(theme, { title: "Темні варіанти ілюстрацій порожніх станів", text: "Додай темні варіанти для `src/empty/*.svg` і вибір за темою.", projectIds: [acme.id], findingIds: [] }),
    status: "running",
    model: "haiku",
    effort: "low",
    taskId: runningTask,
    executorId: executor("Темні варіанти ілюстрацій порожніх станів", "feature/dark-empty-states", "thinking", runningTask),
  });
  registry.addDelegation(theme, {
    title: "Запамʼятовувати вибір теми між сесіями",
    text: "Зроби крок 2 документа `docs/specs/2026-12-20-dark-theme.md`: вибір теми губиться після перезавантаження.\n\nПеревірка: увімкнути темну тему, перезавантажити сторінку, тема лишається темною.",
    projectIds: [acme.id],
    findingIds: [],
    documents: [
      {
        projectId: acme.id,
        path: "docs/specs/2026-12-20-dark-theme.md",
        content: "# Темна тема\n\n## Рішення\n\n1. Кольори графіків беруться з токенів теми.\n2. Вибір теми зберігається в `localStorage` під ключем `acme.theme`. Зараз `src/theme/toggle.ts:24` пише в `sessionStorage`, а `src/theme/boot.ts:9` читає з `localStorage`.\n\n*Відкинуто:* зберігати вибір у профілі користувача: тема має працювати й до входу.\n",
      },
    ],
  });

  // A second author with executors of near-identical names, so the board has two families to tell
  // apart (docs/specs/2026-12-28-agents-grouped-by-author.md): one executor asks the operator and
  // carries a branch of its own, so the author's spine runs past that branch to the next executor;
  // one works in the other project, away from its author.
  const store = acmeIds.get("Рефактор стора")!;
  const handOver = (title: string, branch: string, status: SessionStatus, projectId = acme.id): string => {
    const taskId = randomUUID();
    const executorId = executor(title, branch, status, taskId, projectId);
    registry.saveDelegation({
      ...registry.addDelegation(store, { title, text: `${title}: винести стан в окремий модуль стора.`, projectIds: [projectId], findingIds: [] }),
      status: "running",
      model: "haiku",
      effort: "low",
      taskId,
      executorId,
    });
    return executorId;
  };
  handOver("Рефактор стора: кошик", "refactoring/store-cart", "tool");
  const catalog = handOver("Рефактор стора: каталог", "refactoring/store-catalog", "waiting_input");
  registry.createSession({
    projectId: acme.id, name: "ревізія: Рефактор стора: каталог", task: "Рефактор стора: каталог", worktreePath: "", branch: "",
    worktree: false, status: "done", kind: "review", parentSessionId: catalog, model: "opus-5",
  });
  handOver("Рефактор стора: типи", "refactoring/store-types", "thinking", kmq.id);

  // A second project so the project switcher has something to switch to.
  const kmqRows: Demo[] = [
    // A check that did not happen: the stage is ✗ with the reason, and «Створити ПР» checks again.
    { name: "Секція архіву", branch: "feature/archive", status: "done", model: "opus-5", usage: { input: 5_400, output: 2_600, cacheRead: 168_000, cacheWrite: 11_000, cost: 0.74 }, check: { trigger: "pr", state: "failed", reason: "timeout", findings: [] } },
    // A pull request opened with no check before it: the stage says so and offers «Запустити Ревізора».
    { name: "Експорт у CSV", branch: "feature/csv-export", status: "in_review", model: "opus-5", usage: { input: 3_900, output: 1_700, cacheRead: 88_000, cacheWrite: 6_200, cost: 0.41 }, check: { trigger: "pr", state: "failed", reason: "pr_unchecked", findings: [] } },
    // A question in plain text: the same «чекає відповіді» as an open form, kept until it is answered.
    { name: "Документ про архів", branch: "docs/archive-spec", status: "done", model: "opus-5", awaitingReply: "Підтверджуєте документ, щоб я починав реалізацію?", usage: { input: 4_300, output: 2_100, cacheRead: 120_000, cacheWrite: 8_800, cost: 0.55 } },
    { name: "Тумблер worktree", branch: "feature/worktree-toggle", status: "thinking", model: "sonnet-4.5", usage: { input: 1_800, output: 900, cacheRead: 42_000, cacheWrite: 3_100, cost: 0.16 } },
  ];
  for (const r of kmqRows) seed(kmq.id, r);
}
