import { describe, expect, test } from "vitest";
import {
  expandScenario,
  explorationFlowsBlock,
  explorationFocusBlock,
  explorationScenarioInput,
  exploratoryTesterContract,
  finalizePlan,
  finishedRunStatus,
  parseDraftedSteps,
  parseRefinedSteps,
  applyStepChanges,
  draftStepsPrompt,
  refineRunFor,
  repeatedScenarios,
  scenarioRunActions,
  renderTestRunTask,
  runIssues,
  scenarioTesterContract,
  testRunRefusal,
  testRunStepsBlock,
  testScenarioError,
  TestScenarioCycleError,
  withExploredStep,
  withStepResult,
  disputableStep,
  disputeReplyPrompt,
  parseDisputeReply,
  type TestRun,
  type TestRunMessage,
  type TestRunPlan,
  type TestScenario,
  type TestStep,
} from "../src/testing";

const act = (id: string, text: string, expected = ""): TestStep => ({ id, kind: "action", text, expected });
const ref = (id: string, scenarioId: string): TestStep => ({ id, kind: "scenario", scenarioId });

function scenario(id: string, title: string, steps: TestStep[], cleanup: TestStep[] = []): TestScenario {
  return { id, projectId: "p", title, description: "", steps, cleanup, createdBy: "u", updatedBy: null, createdAt: "", updatedAt: "" };
}

const login = scenario("login", "Залогінитись", [act("a", "Відкрити /login"), act("b", "Увійти як «адмін»", "Видно дашборд")]);
const product = scenario(
  "product",
  "Товар",
  [ref("c", "login"), act("d", "Створити товар", "Товар у списку"), act("e", "Деактивувати товар", "Статус «Неактивний»")],
  [act("f", "Видалити товар")],
);
const byId = new Map([login, product].map((s) => [s.id, s] as const));
const AT = "2026-12-02T10:00:00.000Z";

describe("expandScenario", () => {
  test("a reference becomes a group of the referenced scenario's current steps; ids run through main then cleanup", () => {
    const plan = expandScenario(product, byId);
    expect(plan.main[0]).toMatchObject({ kind: "group", id: "g1", scenarioId: "login", title: "Залогінитись" });
    expect(plan.main[0]!.kind === "group" && plan.main[0]!.children.map((n) => n.kind === "action" && n.id)).toEqual(["1", "2"]);
    expect(plan.main.slice(1).map((n) => n.kind === "action" && n.id)).toEqual(["3", "4"]);
    expect(plan.cleanup.map((n) => n.kind === "action" && n.id)).toEqual(["5"]);
  });

  test("a cycle through references is refused at run time too", () => {
    const a = scenario("a", "A", [ref("x", "b")]);
    const b = scenario("b", "B", [ref("y", "a")]);
    expect(() => expandScenario(a, new Map([a, b].map((s) => [s.id, s] as const)))).toThrow(TestScenarioCycleError);
  });
});

describe("testScenarioError", () => {
  test("refuses a reference that leads back to the scenario being saved", () => {
    const input = { title: "Залогінитись", description: "", steps: [ref("z", "product")], cleanup: [] };
    expect(testScenarioError("login", input, [login, product])).toEqual({ kind: "cycle", via: "product" });
    expect(testScenarioError("login", { ...input, steps: [ref("z", "login")] }, [login, product])).toEqual({ kind: "self-ref" });
  });

  test("a scenario needs a title and at least one step", () => {
    expect(testScenarioError(undefined, { title: " ", description: "", steps: [act("a", "x")], cleanup: [] }, [])).toEqual({ kind: "title" });
    expect(testScenarioError(undefined, { title: "T", description: "", steps: [], cleanup: [] }, [])).toEqual({ kind: "no-steps" });
  });
});

describe("finalizePlan", () => {
  test("after a failed group the unreported main steps are blocked by it; the cleanup is never blocked", () => {
    let plan: TestRunPlan = expandScenario(product, byId);
    plan = withStepResult(plan, "1", { status: "passed", note: "", at: AT });
    plan = withStepResult(plan, "2", { status: "failed", note: "Невірний пароль", at: AT });
    const done = finalizePlan(plan, AT);
    const main = done.main.slice(1).map((n) => n.kind === "action" && n.result);
    expect(main).toEqual([
      { status: "blocked", note: "", blockedBy: "g1", at: AT },
      { status: "blocked", note: "", blockedBy: "g1", at: AT },
    ]);
    expect(done.cleanup[0]!.kind === "action" && done.cleanup[0]!.result?.status).toBe("skipped");
    expect(finishedRunStatus(done)).toBe("failed");
  });

  test("a failed plain step blocks nothing: what was not reached is skipped", () => {
    let plan = expandScenario(product, byId);
    for (const id of ["1", "2", "4", "5"]) plan = withStepResult(plan, id, { status: "passed", note: "", at: AT });
    plan = withStepResult(plan, "3", { status: "failed", note: "", at: AT });
    const done = finalizePlan(expandScenario(scenario("s", "S", [act("a", "x"), act("b", "y")]), byId), AT);
    expect(done.main.map((n) => n.kind === "action" && n.result?.status)).toEqual(["skipped", "skipped"]);
    expect(finishedRunStatus(done)).toBe("passed");
    expect(finishedRunStatus(finalizePlan(plan, AT))).toBe("failed");
  });
});

describe("runIssues and the task text", () => {
  test("failed and blocked steps and problems are issues; a step blocked by a failed group is not repeated", () => {
    let plan = expandScenario(product, byId);
    plan = withStepResult(plan, "1", { status: "passed", note: "", at: AT });
    plan = withStepResult(plan, "2", { status: "failed", note: "Невірний пароль", screenshot: "p/r/x.png", at: AT });
    plan = finalizePlan(plan, AT);
    const run = { plan, problems: [{ id: "p1", title: "Помилка в консолі", details: "TypeError", at: AT }], filings: { p1: { kind: "board" as const, taskId: "t1" } } };
    const issues = runIssues(run);
    expect(issues.map((i) => [i.ref, i.kind, i.path])).toEqual([
      ["2", "step", ["Залогінитись"]],
      ["p1", "problem", []],
    ]);
    expect(issues[1]!.filed).toEqual({ kind: "board", taskId: "t1" });
    const task = renderTestRunTask("Товар", issues, { project: "Acme", scenario: "Товар", target: "branch `dev`", startedAt: AT });
    expect(task.title).toBe("Тестування «Товар»: 2 проблем");
    expect(task.description).toContain("**Expected:** Видно дашборд");
    expect(task.description).toContain("**Result:** failed — Невірний пароль");
    expect(renderTestRunTask("Товар", [issues[1]!], { project: "Acme", scenario: "Товар", target: "", startedAt: AT }).title).toBe("Товар: Помилка в консолі");
  });
});

describe("testRunRefusal", () => {
  test("a web project needs the desktop app; a Mobile one does not; a back-end one cannot run", () => {
    expect(testRunRefusal({ platform: "web", browserHost: false, bound: true })).toBe("no-browser");
    expect(testRunRefusal({ platform: "mobile", browserHost: false, bound: true })).toBeNull();
    expect(testRunRefusal({ platform: "backend", browserHost: true, bound: true })).toBe("platform");
  });

  test("a session target must be an open agent session nobody else is testing", () => {
    const session = { kind: "agent", status: "done", worktree: true, worktreePath: "/w", testerOpen: false };
    expect(testRunRefusal({ platform: "web", browserHost: true, bound: true, session })).toBeNull();
    expect(testRunRefusal({ platform: "web", browserHost: true, bound: true, session: { ...session, testerOpen: true } })).toBe("session-tested");
    expect(testRunRefusal({ platform: "web", browserHost: true, bound: true, session: { ...session, status: "tool" } })).toBe("session-busy");
    expect(testRunRefusal({ platform: "web", browserHost: true, bound: true, session: { ...session, worktreePath: "" } })).toBe("session-finished");
  });
});

describe("prompt pieces", () => {
  test("the steps block names every step id and the cleanup section", () => {
    const block = testRunStepsBlock(expandScenario(product, byId));
    expect(block).toContain("- Scenario «Залогінитись» (`g1`):\n  - `1`: Відкрити /login");
    expect(block).toContain("After the run — always");
    expect(block).toContain("- `5`: Видалити товар");
  });

  test("the contract names the platform's own tools", () => {
    expect(scenarioTesterContract("web", "[kermanych-test] x")).toContain("browser_type_credential");
    expect(scenarioTesterContract("mobile", "[kermanych-test] x")).not.toContain("browser_");
  });

  test("drafted steps: JSON with prose around it is read; unknown scenario references are dropped", () => {
    let n = 0;
    const drafted = parseDraftedSteps(
      'Ось: [{"kind":"scenario","scenarioId":"login"},{"kind":"scenario","scenarioId":"ghost"},{"kind":"action","text":"Створити товар","expected":"Є в списку"}]',
      new Set(["login"]),
      () => `s${++n}`,
    );
    expect(drafted).toEqual({
      steps: [
        { id: "s1", kind: "scenario", scenarioId: "login" },
        { id: "s2", kind: "action", text: "Створити товар", expected: "Є в списку" },
      ],
      warnings: [],
    });
    expect(parseDraftedSteps("не JSON", new Set(), () => "x")).toBeUndefined();
  });

  test("drafted steps: the object answer keeps its warnings; a single-step array is still an array", () => {
    const drafted = parseDraftedSteps(
      '{"steps":[{"kind":"action","text":"Увійти як owner","expected":"Дашборд"}],"warnings":["Немає акаунта з роллю owner", 3, "  "]}',
      new Set(),
      () => "x",
    );
    expect(drafted).toEqual({ steps: [{ id: "x", kind: "action", text: "Увійти як owner", expected: "Дашборд" }], warnings: ["Немає акаунта з роллю owner"] });
    expect(parseDraftedSteps('[{"kind":"action","text":"Відкрити /","expected":""}]', new Set(), () => "y")?.steps).toHaveLength(1);
  });

  test("the draft prompt names the accounts by name and note only, and what each scenario already includes", () => {
    const create = scenario("create", "Створити товар", [ref("x", "login"), act("y", "Створити")]);
    const prompt = draftStepsPrompt("увійти як owner → видалити товар", [login, create], {
      accounts: [{ name: "admin", note: "повні права" }],
      loginPath: "/sign-in",
      notes: "Не видаляти чужі товари",
      platform: "web",
      code: true,
    });
    expect(prompt).toContain("- «admin» — повні права");
    expect(prompt).toContain("Sign-in page: /sign-in");
    expect(prompt).toContain("Не видаляти чужі товари");
    expect(prompt).toContain("`create`: Створити товар (already includes: «Залогінитись»)");
    expect(prompt).toContain("read, grep and glob");
    expect(draftStepsPrompt("x", [], { accounts: [], loginPath: "", notes: "", platform: "web", code: false })).toContain("You cannot see the app");
  });
});

describe("a scenario walked twice", () => {
  test("a direct reference and the same one inside another reference are counted; a single one is not", () => {
    const create = scenario("create", "Створити товар", [ref("x", "login"), act("y", "Створити")]);
    const all = new Map([login, create].map((s) => [s.id, s] as const));
    expect(repeatedScenarios({ steps: [ref("1", "login"), ref("2", "create")], cleanup: [] }, all)).toEqual([{ scenarioId: "login", title: "Залогінитись", times: 2 }]);
    expect(repeatedScenarios({ id: "del", steps: [ref("2", "create"), act("3", "Видалити")], cleanup: [] }, all)).toEqual([]);
  });
});

describe("refining steps from a run", () => {
  const run = (scenarioId: string, plan: TestRunPlan, status: TestRun["status"] = "failed") => ({ scenarioId, plan, status });
  const reported = (plan: TestRunPlan, id: string, status: "passed" | "failed" | "blocked", note = "") => withStepResult(plan, id, { status, note, at: AT });

  test("a run's own top-level actions belong to its scenario; a referenced scenario's are its group's", () => {
    const plan = expandScenario(product, byId);
    expect(scenarioRunActions(run("product", plan), "product")?.map((a) => a.text)).toEqual(["Створити товар", "Деактивувати товар", "Видалити товар"]);
    expect(scenarioRunActions(run("product", plan), "login")?.map((a) => a.text)).toEqual(["Відкрити /login", "Увійти як «адмін»"]);
    expect(scenarioRunActions(run("product", plan), "ghost")).toBeUndefined();
  });

  test("the run to learn from is the newest ended one where the agent reported one of the scenario's steps", () => {
    const plan = expandScenario(product, byId);
    const onlyLogin = finalizePlan(reported(plan, "1", "failed", "немає акаунта owner"), AT);
    const active = run("product", reported(plan, "3", "passed"), "running");
    const older = run("product", reported(plan, "3", "failed", "кнопки немає"));
    // `onlyLogin` reported nothing of «Товар»'s own steps: the rest were closed by Kermanych.
    expect(refineRunFor([active, run("product", onlyLogin), older], "product")).toBe(older);
    expect(refineRunFor([active, run("product", onlyLogin), older], "login")?.plan).toBe(onlyLogin);
  });

  test("only changed action steps of the scenario come back, and apply to the steps by id", () => {
    const steps = [ref("c", "login"), act("d", "Створити товар", "Товар у списку"), act("e", "Видалити в рядку списку", "Рядок зник")];
    const refined = parseRefinedSteps(
      '{"changes":[{"stepId":"e","text":"Відкрити товар і натиснути Delete","expected":"Товару немає в списку","reason":"Delete є лише на сторінці товару"},' +
        '{"stepId":"d","text":"Створити товар","expected":"Товар у списку"},{"stepId":"c","text":"x"},{"stepId":"ghost","text":"y"}],"warnings":["Роль owner відсутня"]}',
      steps,
    );
    expect(refined).toEqual({
      changes: [{ stepId: "e", text: "Відкрити товар і натиснути Delete", expected: "Товару немає в списку", reason: "Delete є лише на сторінці товару" }],
      warnings: ["Роль owner відсутня"],
    });
    expect(applyStepChanges(steps, refined!.changes)[2]).toEqual(act("e", "Відкрити товар і натиснути Delete", "Товару немає в списку"));
    expect(parseRefinedSteps("[]", steps)).toBeUndefined();
  });
});

// docs/specs/2026-12-06-exploratory-testing.md. What the operator would notice going wrong: a
// recorded step landing in the wrong section or overwriting another, a saved scenario that lost
// the «Після запуску» steps, an exploration that rebuilds a flow the project already has.
describe("an exploratory run", () => {
  const passed = { status: "passed" as const, note: "", at: AT };

  test("each recorded step is appended to its section under the next id, with its verdict", () => {
    let { plan, id } = withExploredStep({ main: [], cleanup: [] }, { text: "Увійти як «admin»", expected: "Видно дашборд", result: passed });
    expect(id).toBe("1");
    ({ plan, id } = withExploredStep(plan, { text: "Створити товар", expected: "Товар у списку", result: { status: "failed", note: "Помилка 500", at: AT } }));
    ({ plan, id } = withExploredStep(plan, { text: "Видалити товар", expected: "Товару немає", result: passed, cleanup: true }));
    expect(id).toBe("3");
    expect(plan.main.map((n) => n.kind === "action" && [n.id, n.text, n.result?.status])).toEqual([
      ["1", "Увійти як «admin»", "passed"],
      ["2", "Створити товар", "failed"],
    ]);
    expect(plan.cleanup.map((n) => n.kind === "action" && [n.id, n.text])).toEqual([["3", "Видалити товар"]]);
    // The failed step is an issue of the run like any failed step, and the run ends failed.
    expect(runIssues({ plan, problems: [], filings: {} }).map((i) => [i.ref, i.details])).toEqual([["2", "Помилка 500"]]);
    expect(finishedRunStatus(finalizePlan(plan, AT))).toBe("failed");
  });

  test("the scenario offered from it carries the flow's title, description and both sections, with fresh step ids", () => {
    let plan = withExploredStep({ main: [], cleanup: [] }, { text: "Створити товар", expected: "Товар у списку", result: passed }).plan;
    plan = withExploredStep(plan, { text: "Видалити товар", expected: "", result: passed, cleanup: true }).plan;
    let n = 0;
    const input = explorationScenarioInput({ scenarioTitle: " Товар: створити ", plan, exploration: { hint: "", description: "Створити товар і прибрати його." } }, () => `s${++n}`);
    expect(input).toEqual({
      title: "Товар: створити",
      description: "Створити товар і прибрати його.",
      steps: [{ id: "s1", kind: "action", text: "Створити товар", expected: "Товар у списку" }],
      cleanup: [{ id: "s2", kind: "action", text: "Видалити товар", expected: "" }],
    });
  });

  test("the agent is told what the scenarios and earlier explorations already cover", () => {
    const described = { ...product, description: "увійти →\n створити товар" };
    const block = explorationFlowsBlock([login, described], ["Замовлення: оформити", "Товар", " ", "Замовлення: оформити"]);
    expect(block).toContain("- «Залогінитись» — Відкрити /login → Увійти як «адмін»");
    expect(block).toContain("- «Товар» — увійти → створити товар");
    // A flow already saved under its title is not listed twice, nor is a repeated or empty title.
    expect(block.split("not saved as scenarios:\n")[1]).toBe("- «Замовлення: оформити»");
    expect(explorationFlowsBlock([], [])).toBe("Saved scenarios of the project:\n(none yet)");
  });

  test("the operator's hint decides the flow; without one the agent chooses", () => {
    expect(explorationFocusBlock("  розділ Товари  ")).toContain("розділ Товари");
    expect(explorationFocusBlock(" ")).toContain("choose the flow yourself");
  });

  test("the contract names the recording tools and the platform's own tools", () => {
    const web = exploratoryTesterContract("web", "[kermanych-test] x");
    expect(web).toContain("record_flow_step");
    expect(web).toContain("describe_flow");
    expect(web).toContain("report_test_problem");
    expect(web).toContain("[kermanych-test] x");
    expect(web).not.toContain("report_step_result");
    expect(exploratoryTesterContract("mobile", "[kermanych-test] x")).not.toContain("browser_");
  });

  test("a task filed from it names the flow, or only the problem when the agent named none", () => {
    const issue = { ref: "p1", kind: "problem" as const, title: "Кнопку «Зберегти» не видно", expected: "", details: "Під складкою", path: [] };
    const origin = { project: "Acme", scenario: "", target: "branch `dev`", startedAt: AT, exploration: true };
    const unnamed = renderTestRunTask("", [issue], origin);
    expect(unnamed.title).toBe("Кнопку «Зберегти» не видно");
    expect(unnamed.description).toContain("Found by a Kermanych exploratory test run: project «Acme», branch `dev`");
    const named = renderTestRunTask("Товар: створити", [issue, issue], { ...origin, scenario: "Товар: створити" });
    expect(named.title).toBe("Дослідницьке тестування «Товар: створити»: 2 проблем");
    expect(named.description).toContain("flow «Товар: створити»");
  });
});

// docs/specs/2026-12-14-testing-verdict-dispute.md
describe("disputing a verdict", () => {
  const ctx = { accounts: [{ name: "admin", note: "" }], loginPath: "/login", notes: "", platform: "web" as const, code: true };
  // «Залогінитись» passed; «Створити товар» failed with a screenshot; the agent never reached
  // «Деактивувати»; the clean-up step is one Kermanych blocked.
  const plan: TestRunPlan = {
    main: [
      { kind: "group", id: "g1", scenarioId: "login", title: "Залогінитись", children: [{ kind: "action", id: "1", text: "Відкрити /login", expected: "Форма", result: { status: "passed", note: "ok", at: AT } }] },
      { kind: "action", id: "2", text: "Створити товар", expected: "Товар у списку", result: { status: "failed", note: "Товару немає в списку", screenshot: "p/r/1.png", at: AT } },
      { kind: "action", id: "3", text: "Деактивувати товар", expected: "", result: { status: "skipped", note: "", at: AT } },
    ],
    cleanup: [{ kind: "action", id: "4", text: "Видалити товар", expected: "", result: { status: "blocked", note: "", blockedBy: "g1", at: AT } }],
  };
  const run = { scenarioTitle: "Товар", target: { kind: "branch" as const, branch: "dev" }, plan, summary: "1 з 2 пройдено" };
  const msg = (text: string, extra: Partial<TestRunMessage> = {}): TestRunMessage => ({ id: text, runId: "r", author: "member", memberId: "u2", text, at: AT, ...extra });

  test("only a verdict the agent gave can be disputed: not a skipped step, not one Kermanych blocked", () => {
    expect(["1", "2", "3", "4"].map((id) => !!disputableStep(plan, id))).toEqual([true, true, false, false]);
    expect(disputableStep(plan, "nope")).toBeUndefined();
  });

  test("the prompt gives every step's id, verdict and note, marks what cannot change, and ends with the discussion", () => {
    const prompt = disputeReplyPrompt({
      run,
      messages: [msg("Товар з'являється на другій сторінці", { stepId: "2" })],
      stepId: "2",
      screenshot: true,
      context: ctx,
    });
    expect(prompt).toContain("the test scenario «Товар» in the running app (branch `dev`)");
    expect(prompt).toContain("- step `1` (in «Залогінитись»): Відкрити /login — expected: Форма\n  verdict: passed\n  your note: ok");
    expect(prompt).toContain("- step `2`: Створити товар — expected: Товар у списку\n  verdict: FAILED (a screenshot was taken)\n  your note: Товару немає в списку");
    expect(prompt).toContain("- step `3`: Деактивувати товар\n  verdict: not reached — cannot be changed");
    expect(prompt).toContain("After the run (clean-up):\n- step `4`: Видалити товар\n  verdict: blocked by an earlier failure, never walked — cannot be changed");
    expect(prompt).toContain("about step `2`; its screenshot is attached");
    expect(prompt).toContain("- «admin»");
    expect(prompt.endsWith("Member [about step `2`]: Товар з'являється на другій сторінці")).toBe(true);
  });

  test("an earlier change is shown as the agent's own words and the verdict it gave during the run", () => {
    const revised: TestRunPlan = withStepResult(plan, "2", { status: "passed", note: "На другій сторінці", at: AT, revised: { from: "failed", note: "Товару немає в списку", by: "u2", at: AT } });
    const prompt = disputeReplyPrompt({
      run: { ...run, plan: revised },
      messages: [msg("перше"), { ...msg("Погоджуюсь"), author: "agent", stepId: "2", verdict: { stepId: "2", from: "failed", to: "passed" } }, msg("А крок 1?")],
      screenshot: false,
      context: { ...ctx, code: false },
    });
    expect(prompt).toContain("  during the run you said FAILED: Товару немає в списку");
    expect(prompt).toContain("You [about step `2`]: Погоджуюсь (you changed step `2` from FAILED to passed)");
    expect(prompt).toContain("about the run as a whole");
    expect(prompt).toContain("You cannot read the app's code here.");
  });

  test("the answer: a reply, and a verdict only for a changeable step and a new status", () => {
    expect(parseDisputeReply('{"reply":"Так, ви праві.","verdict":{"stepId":"2","status":"passed","note":"Товар на другій сторінці"}}', plan)).toEqual({
      reply: "Так, ви праві.",
      verdict: { stepId: "2", status: "passed", note: "Товар на другій сторінці" },
    });
    // Prose around the JSON, no note: the reply is the note.
    expect(parseDisputeReply('Ось:\n{"reply":"Згоден","verdict":{"stepId":"2","status":"passed"}}', plan)?.verdict?.note).toBe("Згоден");
    expect(parseDisputeReply('{"reply":"Лишаю ✗: на скріншоті порожній список","verdict":null}', plan)).toEqual({ reply: "Лишаю ✗: на скріншоті порожній список" });
    // The same status, a step Kermanych blocked, a status the agent does not report: the reply stays, no change.
    expect(parseDisputeReply('{"reply":"ok","verdict":{"stepId":"2","status":"failed"}}', plan)).toEqual({ reply: "ok" });
    expect(parseDisputeReply('{"reply":"ok","verdict":{"stepId":"4","status":"passed"}}', plan)).toEqual({ reply: "ok" });
    expect(parseDisputeReply('{"reply":"ok","verdict":{"stepId":"2","status":"skipped"}}', plan)).toEqual({ reply: "ok" });
    expect(parseDisputeReply('{"verdict":null}', plan)).toBeUndefined();
    expect(parseDisputeReply("Не можу відповісти", plan)).toBeUndefined();
  });
});
