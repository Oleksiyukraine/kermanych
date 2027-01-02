import { describe, it, expect } from "vitest";
import { homedir } from "node:os";
import {
  BRANCH_PREFIXES,
  MANAGEMENT_SECTIONS,
  RISK_CATEGORY_VALUES,
  RISK_EXPORT_FORMATS,
  RISK_RESPONSES_BY_KIND,
  RISK_STATUS_VALUES,
  type ManagementCapacity,
  type ManagementContext,
  type ManagementHome,
  type ManagementMember,
  type ManagementRepo,
  type ManagementRiskRow,
  type Project,
} from "@kermanych/core";
import { buildManagementTurn, managementCwd, managementRepos, todayIso } from "../src/management/management-prompt";

function project(p: Partial<Project> & { id: string }): Project {
  return { name: p.id, localRepoPath: "", createdAt: "2026-08-30T00:00:00.000Z", ...p };
}

const context: ManagementContext = {
  workspaceName: "Acme",
  section: "management-risks",
  risks: [],
  members: [],
};

// A fixed «today». The context block now anchors relative periods («реліз-ноти за останній
// тиждень») to this date, so a test that read the real clock would assert a different string
// tomorrow.
const TODAY = "2026-09-01";

describe("managementRepos", () => {
  it("keeps the requested order and drops ids the local registry does not know", () => {
    const projects = [
      project({ id: "a", name: "Альфа", localRepoPath: "/repos/alpha" }),
      project({ id: "b", name: "Бета", localRepoPath: "/repos/beta", defaultBranch: "main", conventions: "squash" }),
    ];
    const repos = managementRepos(projects, [
      { id: "b", gitRemoteUrl: "git@github.com:acme/beta.git" },
      { id: "zzz" },
      { id: "a" },
    ]);
    expect(repos.map((r) => r.projectId)).toEqual(["b", "a"]);
    expect(repos[0]).toEqual({
      projectId: "b",
      name: "Бета",
      localRepoPath: "/repos/beta",
      gitRemoteUrl: "git@github.com:acme/beta.git",
      defaultBranch: "main",
      conventions: "squash",
    });
    // The remote is the browser's half of the join and the path is the api's: a project the
    // cloud knows a remote for but nobody bound here keeps the remote and reports no path,
    // rather than having a directory invented for it.
    expect("gitRemoteUrl" in repos[1]!).toBe(false);
    expect(managementRepos([project({ id: "a" })], [{ id: "a" }])[0]?.localRepoPath).toBe("");
  });
});

describe("managementCwd", () => {
  it("prefers the first bound repo and falls back to the home directory", () => {
    const unbound: ManagementRepo = { projectId: "a", name: "Альфа", localRepoPath: "" };
    const bound: ManagementRepo = { projectId: "b", name: "Бета", localRepoPath: "/repos/beta" };
    expect(managementCwd([unbound, bound])).toBe("/repos/beta");
    expect(managementCwd([unbound])).toBe(homedir());
    expect(managementCwd([])).toBe(homedir());
  });
});

describe("buildManagementTurn", () => {
  const repos: ManagementRepo[] = [
    { projectId: "a", name: "Альфа", localRepoPath: "/repos/alpha", defaultBranch: "main" },
    { projectId: "b", name: "Бета", localRepoPath: "" },
  ];

  it("states every section's limitation on the first turn", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "що тут?" });
    for (const s of MANAGEMENT_SECTIONS) {
      expect(out).toContain(`${s.name} · ${s.label} · capability=${s.capability}`);
      // Verbatim: the refusal the user reads must be the sentence the section table owns.
      if (s.limitation) expect(out).toContain(s.limitation);
    }
    expect(out).toContain("```kermanych-action");
    expect(out).toContain('"kind": "unsupported"');
  });

  // Rule ґ is the ONE line that varies with the operator's locale: the model is told which
  // language to answer in, while the rest of the contract stays a Ukrainian template.
  it("names the operator's locale in the answer directive, and defaults to Ukrainian", () => {
    const en = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?", locale: "en" });
    expect(en).toContain("(ґ) Відповідай англійською мовою (en).");
    const uk = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?", locale: "uk" });
    expect(uk).toContain("(ґ) Відповідай українською мовою (uk).");
    // No locale sent → the previous behaviour (Ukrainian), never a blank or English default.
    const bare = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(bare).toContain("(ґ) Відповідай українською мовою (uk).");
  });

  // The write protocol must describe EXACTLY what the validator accepts. A vocabulary that
  // drifts from @kermanych/core is how the assistant starts filing risks that are refused
  // one round trip later, or — worse — stops offering a category the register needs.
  it("teaches the write protocol from the register's own vocabulary", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain('"kind": "risk.create"');
    expect(out).toContain('"kind": "risk.update"');
    expect(out).toContain('"kind": "risk.delete"');
    for (const c of RISK_CATEGORY_VALUES) expect(out).toContain(c);
    for (const s of RISK_STATUS_VALUES) expect(out).toContain(s);
    expect(out).toContain(`threat → ${RISK_RESPONSES_BY_KIND.threat.join(", ")}`);
    expect(out).toContain(`opportunity → ${RISK_RESPONSES_BY_KIND.opportunity.join(", ")}`);
    // Server-owned columns are never offered: a model that sends `code` is guessing at a
    // value the trigger mints under an advisory lock.
    expect(out).toContain("Не передавай code, exposure, emv");
  });

  // Export is a READ, and rule (в) answers reads in prose — so without its own rule the model
  // pastes the register into the chat instead of producing the file. The format list is the
  // validator's, and a missing format is a question, not a default.
  it("teaches exporting the register as an action with the dialog's formats", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain('"kind": "risk.export"');
    expect(out).toContain("(в-2) ЕКСПОРТ РЕЄСТРУ РИЗИКІВ");
    expect(out).toContain(`format — ${RISK_EXPORT_FORMATS.join(" | ")}`);
    expect(out).toContain("Якщо формат не названо — спитай прозою");
  });

  // The distinction the delete action stands or falls on. Deleting a risk that HAPPENED
  // destroys the lessons-learned input the register exists to produce, so the prompt has to
  // teach «закрити» and «видалити» as different answers to different questions — and say
  // that the second is irreversible and owner-only. Prose the model can read past is not
  // enough here: this is the one action with no undo behind it.
  it("teaches closing and deleting a risk as different acts, and says delete is final", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain("ЗАКРИТИ ЧИ ВИДАЛИТИ");
    expect(out).toContain("НАЗАВЖДИ");
    // The legitimate case is named, so a «прибери тестовий рядок» is not refused as
    // unsupported the way it was before the action existed.
    expect(out).toContain("тестовий запис");
    // And the gate is stated, so the assistant does not promise a delete it cannot perform.
    expect(out).toContain("лише ВЛАСНИК воркспейсу");
  });

  it("omits the contract on a follow-up but keeps the context and the message", () => {
    const later = buildManagementTurn({ first: false, repos, context, today: TODAY, text: "а тепер поясни" });
    expect(later).not.toContain("ПРОТОКОЛ ДІЙ");
    expect(later).not.toContain("```kermanych-action");
    expect(later).toContain("── КОНТЕКСТ ──");
    expect(later).toContain("а тепер поясни");
    // The contract is ~2 KB of rules; re-sending it every turn would debit the plan for
    // text the same omp child already has.
    expect(later.length).toBeLessThan(
      buildManagementTurn({ first: true, repos, context, today: TODAY, text: "а тепер поясни" }).length,
    );
  });

  it("renders every repository of the workspace, bound and unbound", () => {
    const out = buildManagementTurn({ first: false, repos, context, today: TODAY, text: "?" });
    expect(out).toContain("- Альфа · /repos/alpha · гілка: main");
    expect(out).toContain("- Бета · не привʼязаний на цій машині");
    // The active section is named in the token rule (б) compares against, so the model can
    // tell «may write» from «may only describe» without translating a word.
    expect(out).toContain("Активний розділ: management-risks (Risk Registry, capability=read_write)");
    expect(out.trimEnd().endsWith("?")).toBe(true);
  });

  // The release protocol must describe EXACTLY what `validateManagementAction` accepts, for
  // the same reason the risk one must: the two fields a wrong action costs real money for are
  // the project (the wrong repository writes about somebody else's work) and the range (prose
  // left in a date field is refused a round trip later).
  it("teaches the release-notes action and anchors relative periods to today", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain('"kind": "release.notes"');
    expect(out).toContain("Дозволені ТІЛЬКИ такі форми");
    expect(out).toContain('"rangeFrom": "РРРР-ММ-ДД"');
    // The anchor itself, re-sent every turn because the answer changes at midnight.
    expect(out).toContain(`Сьогодні: ${TODAY}`);
    expect(buildManagementTurn({ first: false, repos, context, today: TODAY, text: "?" })).toContain(
      `Сьогодні: ${TODAY}`,
    );
    // Ambiguity is a question, never a guess: one branch of one repository is what gets read.
    expect(out).toContain("спитай прозою, не вгадуй");
    // The operations that stayed on the screen say so here, because a writable row carries no
    // `limitation` for the ui to print.
    expect(out).toContain("Редагувати, копіювати чи видаляти вже збережену нотатку ти не можеш");
  });

  // Rule (а) names the writable sections, and it must name them from the table. The sentence
  // it replaced («сьогодні це лише management-risks») was true for exactly as long as one
  // section had a store, and the drift showed up as the assistant refusing a section it could
  // in fact write.
  it("names every writable section in the rules, from the table", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    const writable = MANAGEMENT_SECTIONS.filter((s) => s.capability === "read_write").map((s) => s.name);
    expect(writable).toContain("management-releases");
    expect(out).toContain(`capability=read_write (${writable.join(", ")})`);
  });

  // The register is state, not contract: it is re-sent every turn, because the assistant
  // filing R-004 on turn two must see R-004 on turn three instead of filing it again.
  it("sends the register with every turn, empty or not", () => {
    const empty = buildManagementTurn({ first: false, repos, context, today: TODAY, text: "?" });
    expect(empty).toContain("Реєстр ризиків воркспейсу (0)");
    expect(empty).toContain("- реєстр порожній");

    const risks: ManagementRiskRow[] = [
      {
        code: "R-001",
        kind: "threat",
        category: "external",
        event: "рахунки не оплачуються",
        probability: 4,
        impact: 5,
        response: "reduce",
        status: "open",
      },
    ];
    const filled = buildManagementTurn({
      first: false,
      repos,
      context: { ...context, risks },
      today: TODAY,
      text: "?",
    });
    expect(filled).toContain("Реєстр ризиків воркспейсу (1)");
    expect(filled).toContain("- R-001 · threat · external · «рахунки не оплачуються» · 4×5=20 · reduce · open");
  });

  // Regression guard for the workspace re-scope: the context block names the Воркспейс and
  // nothing else. A `Проєкт:` line would put a scope in the transcript that the tab no
  // longer has, and the assistant would answer as if one project of the group were «the»
  // subject.
  it("names the workspace and never a project", () => {
    const out = buildManagementTurn({ first: false, repos, context, today: TODAY, text: "?" });
    expect(out).not.toContain("Проєкт:");
    expect(out).toContain("Воркспейс: Acme");
  });

  // The board is not a section, so rule (б) — «capability is not read_write, refuse» — would
  // otherwise be the closest matching rule the model has for «створи тікет», and it would
  // refuse. Rule (в-1) exists to say so out loud, and the ticket protocol has to be in the
  // first turn beside it or the model has the permission and none of the vocabulary.
  it("teaches ticket creation as a cross-section action, not a section write", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain('"kind": "ticket.create"');
    expect(out).toContain("jira_create_issue");
    expect(out).toContain('"kind": "ticket.questions"');
    expect(out).toContain("НІКОЛИ не відповідай unsupported");
    // The routing rule: one board is the default and the other is opt-in by name.
    expect(out).toContain("дошка ЗА ЗАМОВЧУВАННЯМ");
    expect(out).toContain("ТІЛЬКИ тоді, коли користувач прямо назвав Jira");
    // The two requirements a ticket cannot be filed without, and the two it must not carry.
    expect(out).toContain("acceptanceCriteria — обовʼязково");
    expect(out).toContain("НІЯКИХ технічних рішень і технічних порад");
    expect(out).toContain("Тікет з відкритим питанням не створюється");
    // The launch vocabulary is printed from the core constants, never hand-copied — the same
    // rule the risk vocabulary follows.
    expect(out).toContain(`prefix — тип роботи: ${BRANCH_PREFIXES.join(" | ")}`);
    expect(out).not.toContain("platform");
  });

  // The reported failures, stated where the model decides. A create without an issue type was
  // a guaranteed Jira 400 (the old protocol said «leave it out, Jira defaults it» — it does
  // not); a series was filed blindly after its parent failed; a rewrite was made from a
  // truncated copy. The protocol names the fix for each.
  it("teaches the Jira workflow: issue type required, parent first, read before change", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain("issueType ОБОВʼЯЗКОВИЙ");
    expect(out).toContain("створюй ПО ОДНОМУ, батька першим");
    expect(out).toContain("jira_create_issue_link");
    expect(out).toContain("спершу ПРОЧИТАЙ його (jira_get_issue)");
    // A refusal is something to fix with the create screen, not to hand to the operator.
    expect(out).toContain("Відмова Jira");
    expect(out).toContain("jira_get_create_fields");
    expect(out).toContain("обмеження «один тікет за раз» НЕМАЄ");
    // Jira is no longer an action block, so the exhaustive menu must not offer one.
    const menu = out.split("Не вигадуй інші `kind`")[0] ?? "";
    expect(menu).not.toContain("jira.ticket");
  });

  // The reported bug behind the attachment rule: asked to put the operator's image on a Jira
  // ticket, the assistant answered that attachments were impossible. The capability now lives
  // on the tools, and the rule still says out loud what must never be claimed.
  it("forbids denying the attachment capability and keeps the native board's opposite truth", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain("НІКОЛИ не пиши, що вкладення неможливі");
    expect(out).toContain("Вкладень у власної дошки НЕМАЄ");
  });

  // The block is the text closest to the decision, so it repeats the rule where the file is
  // named — and it distinguishes this message's files from the conversation's earlier ones,
  // because a ticket is routinely filed a turn or two after the image arrived.
  it("names the attachment vocabulary in the file block and marks earlier files as earlier", () => {
    const out = buildManagementTurn({
      first: false,
      repos,
      context,
      today: TODAY,
      text: "прикріпи це до тікета",
      attachments: [
        { name: "screen.png" },
        { name: "звіт.pdf", path: "/tmp/kermanych-management/management-w1/звіт.pdf" },
        { name: "старе.png", earlier: true },
      ],
    });
    expect(out).toContain("── ДОЛУЧЕНІ ФАЙЛИ ──");
    expect(out).toContain("files у jira_add_attachment");
    expect(out).toContain("- «screen.png» — зображення, додане до цього повідомлення");
    expect(out).toContain("- «старе.png» — зображення, з попереднього повідомлення цієї розмови");
    expect(out).toContain("- «звіт.pdf» — /tmp/kermanych-management/management-w1/звіт.pdf");
  });

  // The ticket's language is not the conversation's. Rule (ґ) tells the model to answer in the
  // user's language, and with nothing else said a Ukrainian request produced a Ukrainian
  // ticket — a card the rest of the team cannot read. Both halves are asserted: the ticket's
  // fields are English, and the prose the operator reads is still his.
  it("requires the ticket's own text in English regardless of the language of the request", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "створи тікет" });
    expect(out).toContain("МОВА ТІКЕТА — АНГЛІЙСЬКА");
    expect(out).toContain("незалежно від мови розмови");
    expect(out).toContain("ТІЛЬКИ якщо користувач попросив її прямо");
    // The carve-out inside rule (ґ), without which the model has two rules that contradict.
    expect(out).toContain("ВИНЯТОК — текст тікета");
    // Chat prose and the questions stay the operator's language: a model told «English» once
    // starts answering him in English too.
    expect(out).toContain("питання ticket.questions читає користувач — їх пиши його мовою");
  });

  // The roster is the only way an assignee on the NATIVE board can be named:
  // `tasks.assignee_id` is a uuid, the model is shown names, and the browser matches one
  // back. A context block that printed no roster would leave it guessing profile ids.
  it("prints the roster a native-board assignee is named from", () => {
    const members: ManagementMember[] = [
      { name: "olya", role: "developer" },
      { name: "andrii", role: "owner" },
    ];
    const out = buildManagementTurn({ first: false, repos, context: { ...context, members }, today: TODAY, text: "?" });
    expect(out).toContain("Команда воркспейсу (2)");
    expect(out).toContain("- olya · developer");
    expect(out).toContain("- andrii · owner");
    // Named as the NATIVE board's list, because Jira's assignees are a different set and a
    // model that read this line as «the people a ticket may be assigned to» refused every
    // Jira assignee without a Kermanych account.
    expect(out).toContain("на ВЛАСНІЙ дошці");
  });

  // Three states, three different sentences — and they are not interchangeable: no board is
  // the owner's job in Integrations, no token is this operator's, and a writable board is the
  // only one of the three where the Jira tools work.
  it("states whether the Jira board exists and whether this machine may write to it", () => {
    const none = buildManagementTurn({ first: false, repos, context, today: TODAY, text: "?" });
    expect(none).toContain("Дошки Jira: не підключені");

    const readOnly = buildManagementTurn({
      first: false,
      repos,
      context: { ...context, jira: [{ projectKey: "KRM", boardName: "Kermanych board", canWrite: false }] },
      today: TODAY,
      text: "?",
    });
    expect(readOnly).toContain("«Kermanych board» · проєкт KRM");
    expect(readOnly).toContain("БЕЗ особистого токена Jira");

    const writable = buildManagementTurn({
      first: false,
      repos,
      context: { ...context, jira: [{ projectKey: "KRM", boardName: "Kermanych board", canWrite: true }] },
      today: TODAY,
      text: "?",
    });
    expect(writable).toContain("є особистий токен — читай і змінюй інструментами jira_*");
  });

  // Plane's twin of the three states, plus what only Plane needs: the Plane workspace the
  // project lives in, because a Plane token is keyed by it and two connected projects may sit
  // in different ones.
  it("states which Plane projects are connected and whether this machine may write to each", () => {
    const none = buildManagementTurn({ first: false, repos, context, today: TODAY, text: "?" });
    expect(none).toContain("Проєкти Plane: не підключені");

    const out = buildManagementTurn({
      first: false,
      repos,
      context: {
        ...context,
        plane: [
          { projectIdentifier: "WEB", projectName: "Web", siteUrl: "https://app.plane.so", workspaceSlug: "acme", canWrite: true },
          { projectIdentifier: "OPS", projectName: "Ops", siteUrl: "https://plane.acme.io", workspaceSlug: "ops", canWrite: false },
        ],
      },
      today: TODAY,
      text: "?",
    });
    expect(out).toContain("Проєкти Plane (2) — у plane_create_issue назви project");
    expect(out).toContain("- «Web» · проєкт WEB · https://app.plane.so/acme · є особистий токен — читай і змінюй інструментами plane_*");
    expect(out).toContain("- «Ops» · проєкт OPS · https://plane.acme.io/ops · БЕЗ особистого токена Plane");
  });

  // A Jira issue is assigned to an ATLASSIAN account, so the roster cannot answer it: with only
  // the roster to go by, the assistant refused «створи тікет у Jira на Марину» because Maryna
  // has no Kermanych seat. The rule names both sets and sends the Jira name to the tool.
  it("keeps the two assignee sets apart and never refuses a Jira assignee by the roster", () => {
    const out = buildManagementTurn({ first: true, repos, context, today: TODAY, text: "?" });
    expect(out).toContain("У кожної дошки СВІЙ список людей");
    expect(out).toContain("НЕ причина відмовити чи спитати");
    expect(out).toContain("назване імʼя передай у assignee як є");
    // And a named assignee is never turned into a ticket.questions round trip.
    expect(out).toContain("користувач НАЗВАВ, теж не питання");
  });
});

// The anchor the model resolves «за останній тиждень» against. LOCAL, not UTC: the range a
// person means is the one on their own wall calendar, and a UTC date is a day off for half
// the planet for part of every day — which would silently shift a release note's period.
describe("todayIso", () => {
  it("formats the local calendar date, zero-padded", () => {
    expect(todayIso(new Date(2026, 8, 1, 23, 30))).toBe("2026-09-01");
    expect(todayIso(new Date(2026, 11, 31, 0, 5))).toBe("2026-12-31");
  });
});

describe("capacity lines", () => {
  const capacity: ManagementCapacity = {
    from: "2026-08-17",
    to: "2026-10-11",
    hoursPerDay: 8,
    team: [{ week: "2026-08-31", capacityH: 80, plannedH: 30, loggedH: 12 }],
    persons: [
      { name: "Марина", weeks: [{ week: "2026-08-31", capacityH: 40, plannedH: 30, loggedH: 12 }], openIssues: 4, unscheduled: 1, overdue: 0 },
      { name: "", weeks: [{ week: "2026-08-31", capacityH: 0, plannedH: 2.5, loggedH: 0 }], openIssues: 1, unscheduled: 0, overdue: 1 },
    ],
    unscheduled: 1,
    overdue: 1,
  };

  it("prints the team line, one line per person and the unassigned bucket", () => {
    const text = buildManagementTurn({ first: false, repos: [], context: { ...context, capacity }, today: TODAY, text: "?" });
    expect(text).toContain("Навантаження команди Jira (Team Capacity), 2026-08-17 … 2026-10-11");
    expect(text).toContain("8 год/робочий день");
    expect(text).toContain("- КОМАНДА РАЗОМ · без дати 1 · прострочено 1 · 2026-08-31: 42/80 год (лог 12 · план 30)");
    expect(text).toContain("- Марина · відкритих 4 · без дати 1 · прострочено 0 · 2026-08-31: 42/40 год (лог 12 · план 30)");
    expect(text).toContain("- (не призначено) · відкритих 1 · без дати 0 · прострочено 1 · 2026-08-31: 2.5/0 год (лог 0 · план 2.5)");
  });

  it("says capacity is unavailable without a Jira board", () => {
    const text = buildManagementTurn({ first: false, repos: [], context, today: TODAY, text: "?" });
    expect(text).toContain("Навантаження команди (Team Capacity): недоступне");
  });

  it("carries the capacity protocol in the contract", () => {
    const text = buildManagementTurn({ first: true, repos: [], context, today: TODAY, text: "?" });
    expect(text).toContain("НАВАНТАЖЕННЯ КОМАНДИ (management-capacity)");
    expect(text).toContain("management-capacity · Team Capacity · capability=read");
  });
});

// The Home overview lines — what «проаналізуй мою головну» is answered from. The digest is
// the operator's own dashboard, so the block must print exactly what was sent (order, done
// marks, the numbered-run reset the tile renders) and must SAY when there is no snapshot,
// never leave the model to invent one.
describe("home overview lines", () => {
  const home: ManagementHome = {
    tiles: [
      { id: "todo", w: 2, h: 2 },
      { id: "risks", w: 4, h: 1 },
    ],
    todo: [
      { text: "поговорити з Олею", kind: "check", done: true },
      { text: "крок один", kind: "number", done: false },
      { text: "крок два", kind: "number", done: false },
      { text: "звичайний пункт", kind: "check", done: false },
      { text: "нова нумерація", kind: "number", done: false },
    ],
    tasksToday: [
      { name: "Оля", tasks: [{ key: "KRM-1", summary: "полагодити логін", overdue: true }] },
      { name: "", tasks: [{ key: "KRM-2", summary: "без виконавця", overdue: false }] },
    ],
    releases: [{ title: "Серпневий реліз", projectName: "Альфа", createdAt: "2026-08-31T10:00:00.000Z" }],
  };

  it("prints the tiles, the to-do list, today's tasks and the recent notes", () => {
    const out = buildManagementTurn({ first: false, repos: [], context: { ...context, home }, today: TODAY, text: "?" });
    expect(out).toContain("Огляд Home (дашборд management-home)");
    expect(out).toContain("todo 2×2, risks 4×1");
    expect(out).toContain("- #1 [x] поговорити з Олею");
    expect(out).toContain("- #4 [ ] звичайний пункт");
    expect(out).toContain("- #2 1. крок один");
    expect(out).toContain("- #3 2. крок два");
    // A checklist row resets the numbered run — the same count the tile renders.
    expect(out).toContain("- #5 1. нова нумерація");
    expect(out).toContain("- Оля: KRM-1 «полагодити логін» (прострочено)");
    expect(out).toContain("- (не призначено): KRM-2 «без виконавця»");
    expect(out).toContain("- Серпневий реліз · Альфа · 2026-08-31");
  });

  it("says the snapshot is unavailable when the context carries no home digest", () => {
    const out = buildManagementTurn({ first: false, repos: [], context, today: TODAY, text: "?" });
    expect(out).toContain("знімок дашборда цього ходу недоступний");
  });

  it("teaches todo create/update/delete for the Action List, in the menu and the protocol", () => {
    const out = buildManagementTurn({ first: true, repos: [], context, today: TODAY, text: "?" });
    expect(out).toContain("ОГЛЯД HOME (management-home)");
    // In the exhaustive menu — the risk.delete lesson: a verb absent from it is one the
    // model refuses or invents a screen for. All three write verbs are present.
    expect(out).toContain('{ "kind": "todo.create", "items": [ { "text": "…", "kind": "check" | "number" } ] }');
    expect(out).toContain('{ "kind": "todo.update", "index": 1, "patch": { "text": "…", "kind": "check" | "number", "done": true | false } }');
    expect(out).toContain('{ "kind": "todo.delete", "index": 1 }');
    // Update and delete address a row by the #N position the digest prints.
    expect(out).toContain("номер пункта #N");
    // The boundary: only moving and resizing the tiles stays screen work now.
    expect(out).toContain("Пересунути або розтягнути плитки");
    // And the list's scope: this browser only, so the model never promises the team saw it.
    expect(out).toContain("живе лише в браузері оператора");
    // Rule (а) reads the writable set off the table, so home must be in it now.
    expect(out).toMatch(/\(а\) .*management-home/);
  });
});

// The workspace's own board — what «що в нас у роботі?» is answered from, and where
// `ticket.assign` takes its ref.
describe("own board lines", () => {
  const turn = (board: ManagementContext["board"], first = false) =>
    buildManagementTurn({ first, repos: [], context: { ...context, ...(board ? { board } : {}) }, today: TODAY, text: "?" });

  it("prints each card with its ref, status and assignee, and how many are not shown", () => {
    const out = turn({
      rows: [
        { ref: "3f9a0c1d", title: "Експорт", project: "UI", status: "thinking", assignee: "olya" },
        { ref: "77aa0c1d", title: "Логін", project: "API", status: "backlog", assignee: "" },
      ],
      omitted: 12,
      older: true,
    });
    expect(out).toContain("карток 14");
    expect(out).toContain("- 3f9a0c1d · «Експорт» · UI · thinking · olya");
    expect(out).toContain("- 77aa0c1d · «Логін» · API · backlog · без виконавця");
    expect(out).toContain("і ще 12");
    expect(out).toContain("завантажив лише найновіші картки");
  });

  it("tells an empty board from one that is unavailable this turn", () => {
    expect(turn({ rows: [], omitted: 0 })).toContain("- карток немає");
    const absent = turn(undefined);
    expect(absent).toContain("Власна дошка («Дошка» → «Задачі»): цього ходу недоступна");
    expect(absent).not.toContain("- карток немає");
  });

  it("teaches ticket.assign in the menu and keeps it off the trackers and the status", () => {
    const out = turn(undefined, true);
    const menu = out.slice(0, out.indexOf("Не вигадуй інші `kind`"));
    expect(menu).toContain('"kind": "ticket.assign"');
    expect(out).toContain("ticket.assign їх не торкається");
    expect(out).toContain("СТАТУС НЕ ЗМІНЮЄ НІХТО ВРУЧНУ");
    expect(out).toContain("(в-3) ВИКОНАВЕЦЬ КАРТКИ");
  });
});

describe("documentation retrieval block", () => {
  const docsSection: ManagementContext = { ...context, section: "management-docs" };

  it("prints retrieved fragments with a kdoc citation token and teaches the citation format", () => {
    const out = buildManagementTurn({
      first: true,
      repos: [],
      today: TODAY,
      text: "how do I deploy?",
      context: {
        ...docsSection,
        docs: {
          status: "ok",
          projectName: "Alpha",
          fragments: [
            { folder: "docs", path: "deploy.md", headingPath: "# Deploy > ## Staging", startLine: 12, endLine: 20, content: "Run the deploy script." },
          ],
        },
      },
    });
    // The fragment and the exact citation token the model must echo back.
    expect(out).toContain("Документація проєкту «Alpha»");
    expect(out).toContain("docs/deploy.md › # Deploy > ## Staging");
    expect(out).toContain("kdoc:docs|deploy.md|12");
    expect(out).toContain("Run the deploy script.");
    // The protocol teaches the citation format and forbids grepping for docs.
    expect(out).toContain("[шлях › заголовок](kdoc:folder|path|рядок)");
    expect(out).toContain("НЕ використовуй read/grep/glob для документації");
  });

  it("tells the model to say a project is not indexed rather than grep", () => {
    const out = buildManagementTurn({
      first: false,
      repos: [],
      today: TODAY,
      text: "anything?",
      context: { ...docsSection, docs: { status: "not-indexed", projectName: "Beta", fragments: [] } },
    });
    expect(out).toContain("проєкт НЕ проіндексовано");
    expect(out).toContain("не грепай репозиторій");
  });

  it("tells the model that the first index is being built", () => {
    const out = buildManagementTurn({
      first: false, repos: [], today: TODAY, text: "anything?",
      context: { ...docsSection, docs: { status: "indexing", projectName: "Beta", fragments: [] } },
    });
    expect(out).toContain("індексацію запущено");
    expect(out).not.toContain("НЕ проіндексовано");
  });

  it("names the lag of the index, and promises an update only when one is running", () => {
    const turn = (updating: boolean) =>
      buildManagementTurn({
        first: false, repos: [], today: TODAY, text: "anything?",
        context: { ...docsSection, docs: { status: "ok", projectName: "Beta", fragments: [], behind: { files: 7, updating } } },
      });
    expect(turn(true)).toContain("Індекс відстає від репозиторію (файлів: 7) — скажи, що він зараз оновлюється");
    expect(turn(false)).toContain("не обіцяй, що він оновлюється");
  });

  it("omits the documentation block entirely when there is no docs field", () => {
    const out = buildManagementTurn({ first: false, repos: [], today: TODAY, text: "hi", context: docsSection });
    expect(out).not.toContain("Документація проєкту «");
  });
});
