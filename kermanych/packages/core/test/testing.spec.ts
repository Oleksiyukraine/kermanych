import { describe, expect, test } from "vitest";
import {
  expandScenario,
  finalizePlan,
  finishedRunStatus,
  parseDraftedSteps,
  renderTestRunTask,
  runIssues,
  scenarioTesterContract,
  testRunRefusal,
  testRunStepsBlock,
  testScenarioError,
  TestScenarioCycleError,
  withStepResult,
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
    const steps = parseDraftedSteps(
      'Ось: [{"kind":"scenario","scenarioId":"login"},{"kind":"scenario","scenarioId":"ghost"},{"kind":"action","text":"Створити товар","expected":"Є в списку"}]',
      new Set(["login"]),
      () => `s${++n}`,
    );
    expect(steps).toEqual([
      { id: "s1", kind: "scenario", scenarioId: "login" },
      { id: "s2", kind: "action", text: "Створити товар", expected: "Є в списку" },
    ]);
    expect(parseDraftedSteps("не JSON", new Set(), () => "x")).toBeUndefined();
  });
});
