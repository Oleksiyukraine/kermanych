// apps/api/test/cuk-chat.spec.ts
// ЦУК on the shared chat pool: one tool-less child per user on the fast model, the contract
// on the first turn only, `cuk.*` actions parsed out of the reply. The transport is swapped
// the way management-chat.spec.ts swaps it, and the child plays a scripted turn back.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type { ChatHistoryTurn, CukChatAsk, CukContext, ImageInput, RpcEvent } from "@kermanych/core";

type SpawnOpts = { cwd: string; tools?: string[]; noTools?: boolean; model?: string; thinking?: string; mcp?: unknown };
const spawned: SpawnOpts[] = [];
const sent: { kind: "prompt" | "followUp"; text: string; images?: ImageInput[] }[] = [];
let stopped = 0;
let aborted = 0;
// A turn is either played back whole, or — `{ hold }` — plays its frames and then waits for
// `abort()`, which ends it the way omp does: the message closes, `agent_end` follows.
let turns: (RpcEvent[] | { hold: RpcEvent[] })[] = [];

vi.mock("../src/rpc/rpc-session", () => {
  class FakeRpc {
    droppedFrames = 0;
    private cbs: ((e: RpcEvent) => void)[] = [];
    private held = false;
    constructor(opts: SpawnOpts) {
      spawned.push(opts);
    }
    onEvent(cb: (e: RpcEvent) => void) {
      this.cbs.push(cb);
    }
    onExit() {}
    async start() {}
    isAlive() {
      return true;
    }
    async stop() {
      stopped++;
    }
    answerUi() {}
    prompt(text: string, images?: ImageInput[]) {
      sent.push({ kind: "prompt", text, ...(images?.length ? { images } : {}) });
      this.play();
    }
    followUp(text: string, images?: ImageInput[]) {
      sent.push({ kind: "followUp", text, ...(images?.length ? { images } : {}) });
      this.play();
    }
    steer() {}
    abort() {
      aborted++;
      if (!this.held) return;
      this.held = false;
      this.emit([{ type: "message_end", message: { role: "assistant" } }, { type: "agent_end", isTerminal: true }]);
    }
    private emit(events: RpcEvent[]) {
      for (const e of events) for (const cb of this.cbs) cb(e);
    }
    private async play() {
      const next = turns.shift() ?? [{ type: "agent_end" }];
      if (Array.isArray(next)) return this.emit(next);
      this.held = true;
      this.emit(next.hold);
    }
  }
  return { RpcSession: FakeRpc };
});

import { CukChatService } from "../src/cuk/cuk-chat.service";
import { RegistryService } from "../src/registry/registry.service";

const context: CukContext = {
  view: "agents",
  workspace: "Acme",
  project: "Альфа",
  workspaces: [{ name: "Acme", role: "owner", selected: true }],
  projects: [{ name: "Альфа", workspace: "Acme", bound: true, selected: true }],
  sessions: [{ ref: "a1b2c3", project: "Альфа", name: "Вхід через Google", kind: "agent", status: "waiting_input", waiting: true, archived: false }],
  sessionsOmitted: 0,
  board: [],
  boardOmitted: 0,
  places: [{ id: "settings-project", label: "Налаштування проєкту" }],
  notes: [{ text: "перевірити реліз", kind: "check", done: false }],
  now: "2026-11-06T18:42+02:00",
  timeZone: "Europe/Kyiv",
  schedules: [
    { ref: "1a2b3c4d", name: "Вітаміни", type: "reminder", projects: [], when: "щодня о 19:00", next: "2026-11-06T19:00", enabled: true },
    { ref: "5e6f7a8b", name: "Огляд", type: "agent", projects: ["Альфа FE", "Альфа BE"], when: "щопонеділка о 09:00", enabled: false },
  ],
  skills: ["weekly-report"],
  setup: [
    {
      project: "Альфа",
      done: 5,
      total: 7,
      checkedAt: "2026-11-06T08:00",
      missing: [{ label: "MCP-сервери", place: "ai-team:mcp" }, { label: "Тека на цій машині" }, { label: "Slack", place: "management-integrations", optional: true }],
    },
  ],
  advice: [{ code: "dictation", text: "За місяць ви написали агентам 64 повідомлення.", place: "settings:app-voice" }],
};

function ask(text: string, over: Partial<CukChatAsk> = {}): CukChatAsk {
  return { text, context, ...over };
}

function reply(text: string): RpcEvent[] {
  return [
    { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } },
    {
      type: "message_end",
      message: { role: "assistant", model: "claude-sonnet-5", usage: { input: 10, output: 5, cost: { total: 0.01 } } },
    },
    { type: "agent_end", isTerminal: true },
  ];
}

function make() {
  return new CukChatService(new RegistryService(":memory:"));
}

beforeEach(() => {
  spawned.length = 0;
  sent.length = 0;
  stopped = 0;
  aborted = 0;
  turns = [];
});

// docs/specs/2026-12-31-chat-history-after-restart.md: the transcript outlives the child.
describe("CukChatService — a new child under a transcript that goes on", () => {
  const history: ChatHistoryTurn[] = [
    { role: "user", text: "що на дошці в Альфі?" },
    { role: "assistant", text: "Дві картки в роботі." },
  ];
  const BLOCK = "РАНІШЕ В ЦІЙ РОЗМОВІ";

  afterEach(() => vi.useRealTimers());

  it("gives the child started after the idle stop the last turns, and says so", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const svc = make();
    turns = [reply("Дві картки в роботі."), reply("У Беті — одна.")];
    await svc.ask(ask("що на дошці в Альфі?"), "u1");
    vi.setSystemTime(Date.now() + 16 * 60_000);
    const r = await svc.ask(ask("а тепер те саме для Бети", { history }), "u1");
    expect(stopped).toBe(1);
    expect(spawned).toHaveLength(2);
    expect(r.restarted).toBe(true);
    const text = sent[1]!.text;
    // The contract, then what was said, then the message itself.
    const order = ["Ти — ЦУК", BLOCK, "Оператор: що на дошці в Альфі?", "Ти: Дві картки в роботі.", "а тепер те саме для Бети"].map((s) => text.indexOf(s));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("a new child with no history is a new conversation", async () => {
    const svc = make();
    turns = [reply("раз"), reply("два")];
    const absent = await svc.ask(ask("перше"), "u1");
    const empty = await svc.ask(ask("перше", { history: [] }), "u2");
    expect(spawned).toHaveLength(2);
    for (const r of [absent, empty]) expect(r).not.toHaveProperty("restarted");
    for (const s of sent) expect(s.text).not.toContain(BLOCK);
  });

  it("a live child is not told what it already heard", async () => {
    const svc = make();
    turns = [reply("Дві картки в роботі."), reply("ок")];
    await svc.ask(ask("що на дошці в Альфі?"), "u1");
    const r = await svc.ask(ask("дякую", { history }), "u1");
    expect(sent[1]?.kind).toBe("followUp");
    expect(sent[1]?.text).not.toContain(BLOCK);
    expect(r).not.toHaveProperty("restarted");
  });
});

describe("CukChatService", () => {
  it("spawns one tool-less child on the fast model, prompts once and follows up", async () => {
    const svc = make();
    turns = [reply("привіт"), reply("і ще")];
    await svc.ask(ask("хто чекає на мою відповідь?"), "u1");
    await svc.ask(ask("а що на дошці?"), "u1");
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.noTools).toBe(true);
    expect(spawned[0]?.tools).toBeUndefined();
    expect(spawned[0]?.mcp).toBeUndefined();
    expect(spawned[0]?.model).toBe("claude-sonnet-5");
    // Pinned, so the operator's own default (often `max`) does not turn a console answer
    // into a minute of thinking (docs/specs/2026-11-15-faster-assistant-answers.md).
    expect(spawned[0]?.thinking).toBe("low");
    expect(sent.map((s) => s.kind)).toEqual(["prompt", "followUp"]);
    // The contract rides the first turn only; the digest rides both.
    expect(sent[0]?.text).toContain("Ти — ЦУК");
    expect(sent[1]?.text).not.toContain("Ти — ЦУК");
    for (const s of sent) {
      expect(s.text).toContain("a1b2c3");
      expect(s.text).toContain("#1 [ ] перевірити реліз");
    }
    expect(sent[1]?.text).toContain("а що на дошці?");
    // The schedule verbs ride the contract; the clock, the tasks and the skills ride every turn.
    expect(sent[0]?.text).toContain('"kind": "schedule.create"');
    expect(sent[0]?.text).toContain("ТІЛЬКИ аналізує");
    for (const s of sent) {
      expect(s.text).toContain("Зараз: 2026-11-06T18:42+02:00 · часовий пояс Europe/Kyiv");
      expect(s.text).toContain("- 1a2b3c4d · «Вітаміни» · reminder · особиста · щодня о 19:00 · 2026-11-06T19:00 · увімкнена · запусків не видно");
      expect(s.text).toContain("- 5e6f7a8b · «Огляд» · agent · Альфа FE + Альфа BE · щопонеділка о 09:00 · — · на паузі · запусків не видно");
      expect(s.text).toContain("- weekly-report");
      expect(s.text).toContain(
        "- Альфа · 5 з 7 · перевірено 2026-11-06T08:00 · бракує: MCP-сервери → ai-team:mcp; Тека на цій машині → без місця; Slack (за потреби) → management-integrations",
      );
      expect(s.text).toContain("- dictation · За місяць ви написали агентам 64 повідомлення. → settings:app-voice");
    }
  });

  // docs/specs/2027-01-02-cuk-work-state-digest.md.
  it("prints the work state into the digest", async () => {
    const svc = make();
    turns = [reply("ок")];
    const row = context.sessions[0]!;
    const work: CukContext = {
      ...context,
      sessions: [
        { ...row, pr: [{ number: 512, state: "open", ci: "failure", review: "none", conflict: true }] },
        {
          ...row,
          ref: "b2",
          waiting: false,
          pr: [
            { number: 7, state: "open", ci: "success", review: "approved" },
            { number: 8, repo: "Альфа BE", state: "open", ci: "stuck", review: "changes_requested", comments: 3, waits: true },
          ],
        },
        { ...row, ref: "c3", waiting: false, pr: [{ number: 9, state: "merged" }, { number: 10, state: "closed" }, { number: 11 }] },
      ],
      schedules: [
        { ...context.schedules[0]!, last: { at: "2026-11-05T19:00", status: "done", summary: "Усе гаразд" } },
        { ...context.schedules[1]!, last: { at: "2026-11-06T03:00", status: "failed", reason: "Запуск завершився помилкою." } },
      ],
      findings: {
        rows: [{ kind: "security", title: "Токен у лозі", project: "Альфа", date: "2026-11-06" }],
        counts: { bug: 4, security: 1, "tech-debt": 0, docs: 0 },
      },
      plan: [{ provider: "anthropic", windows: [{ label: "5 Hour", usedPercent: 62.9, resets: "2026-11-06T21:00" }, { label: "7 Day", usedPercent: 10 }] }],
      members: ["olia", "Іван Петренко"],
    };
    await svc.ask(ask("що горить?", { context: work }), "u1");
    const text = sent[0]!.text;
    for (const line of [
      " · waiting_input · waiting · ПР #512 · CI впав · конфлікт\n",
      " · ПР #7 · CI пройшов · схвалено · ПР #8 (Альфа BE) · CI завис · просять змін · нових коментарів: 3 · петля чекає оператора\n",
      " · ПР #9 · змерджено · ПР #10 · закрито без мерджу · ПР #11 · стан невідомий\n",
      " · увімкнена · останній запуск 2026-11-05T19:00: виконано — Усе гаразд\n",
      " · на паузі · останній запуск 2026-11-06T03:00: не вдався — Запуск завершився помилкою.\n",
      "Відкриті знахідки вибраного воркспейсу (5: bug 4, security 1) — тип · заголовок · проєкт · дата, найновіші перші:\n- security · Токен у лозі · Альфа · 2026-11-06\n- …і ще 4\n",
      "- anthropic · 5 Hour: використано 62.9%, лишилось 37.1%, скинеться 2026-11-06T21:00; 7 Day: використано 10%, лишилось 90%, час скидання невідомий\n",
      "Учасники воркспейсу (2) — імена для assignee: olia, Іван Петренко\n",
    ])
      expect(text).toContain(line);
  });

  it("says what it was not told, instead of «none»", async () => {
    const svc = make();
    turns = [reply("ок"), reply("ок")];
    await svc.ask(ask("що горить?"), "u1");
    for (const line of ["Відкриті знахідки вибраного воркспейсу: невідомо\n", "Ліміт плану: невідомий\n", "Учасники воркспейсу: невідомо\n"]) expect(sent[0]!.text).toContain(line);
    const { workspace: _none, ...everywhere } = context;
    await svc.ask(ask("а знахідки?", { context: { ...everywhere, findings: { rows: [], counts: { bug: 0, security: 0, "tech-debt": 0, docs: 0 } } } }), "u1");
    expect(sent[1]!.text).toContain("Відкриті знахідки усіх проєктів цієї машини (0) — тип · заголовок · проєкт · дата, найновіші перші:\n- жодної\n");
  });

  it("hands validated actions to the browser and reports a refused one", async () => {
    const svc = make();
    turns = [
      reply(
        'Підготував, підтвердіть на картці.\n\n```kermanych-action\n[{"kind":"agent.start","project":"Альфа","task":"Полагодити вхід"},{"kind":"navigate","place":"settings-project"},{"kind":"session.delete","session":"a1b2c3"}]\n```',
      ),
    ];
    const r = await svc.ask(ask("запусти агента полагодити вхід і відкрий налаштування"), "u1");
    expect(r.text).toBe("Підготував, підтвердіть на картці.");
    expect(r.actions).toEqual([
      { kind: "agent.start", project: "Альфа", task: "Полагодити вхід" },
      { kind: "navigate", place: "settings-project" },
    ]);
    // An irreversible verb is not in the vocabulary: refused, never executed.
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0]?.code).toBe("action_kind_unknown");
    expect(r.model).toBe("claude-sonnet-5");
    expect(r.usage).toEqual({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: 0.01 });
  });

  it("passes images through the image slots", async () => {
    const svc = make();
    turns = [reply("бачу")];
    const data = Buffer.from("png-bytes").toString("base64");
    await svc.ask(ask("що на скріні?", { attachments: [{ name: "s.png", mimeType: "image/png", data }] }), "u1");
    expect(sent[0]?.images).toEqual([{ data, mimeType: "image/png" }]);
  });

  it("keeps one conversation per user", async () => {
    const svc = make();
    turns = [reply("раз"), reply("два"), reply("три")];
    await svc.ask(ask("перше"), "u1");
    await svc.ask(ask("перше"), "u2");
    await svc.ask(ask("друге"), "u1");
    expect(spawned).toHaveLength(2);
    expect(sent.map((s) => s.kind)).toEqual(["prompt", "prompt", "followUp"]);
  });

  it("drops the child on reset, so the next ask starts a new conversation", async () => {
    const svc = make();
    turns = [reply("перша"), reply("друга")];
    await svc.ask(ask("перше"), "u1");
    expect(await svc.reset("u1")).toEqual({ ok: true });
    expect(stopped).toBe(1);
    await svc.ask(ask("знову"), "u1");
    expect(spawned).toHaveLength(2);
    expect(sent.map((s) => s.kind)).toEqual(["prompt", "prompt"]);
    expect(sent[1]?.text).toContain("Ти — ЦУК");
  });

  it("resetting one user leaves another's conversation alone", async () => {
    const svc = make();
    turns = [reply("раз"), reply("два"), reply("три")];
    await svc.ask(ask("перше"), "u1");
    await svc.ask(ask("перше"), "u2");
    await svc.reset("u1");
    await svc.ask(ask("друге"), "u2");
    expect(spawned).toHaveLength(2);
    expect(sent[2]?.kind).toBe("followUp");
  });

  it("threads the operator's locale into the contract", async () => {
    const svc = make();
    turns = [reply("ok")];
    await svc.ask(ask("who is waiting?", { locale: "en" }), "u1");
    expect(sent[0]?.text).toContain("Відповідай англійською мовою (en).");
  });

  it("streams the prose as it is written, a blank line between the turn's messages", async () => {
    const svc = make();
    const delta = (text: string): RpcEvent => ({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
    turns = [
      [
        delta("Шукаю"),
        delta("."),
        { type: "message_end", message: { role: "assistant" } },
        delta("Знайшов."),
        { type: "message_end", message: { role: "assistant" } },
        { type: "agent_end", isTerminal: true },
      ],
    ];
    const got: string[] = [];
    const r = await svc.ask(ask("знайди"), "u1", { delta: (t) => got.push(t), step: () => {} });
    expect(got).toEqual(["Шукаю", ".", "\n\nЗнайшов."]);
    // What streamed is what the reply says.
    expect(got.join("")).toBe(r.text);
  });

  it("stop ends the turn with its prose, runs nothing, and keeps the conversation", async () => {
    const svc = make();
    turns = [
      {
        hold: [
          {
            type: "message_update",
            assistantMessageEvent: { type: "text_delta", delta: 'Відкриваю.\n\n```kermanych-action\n{ "kind": "navigate", "place": "settings-pro' },
          },
        ],
      },
      reply("далі"),
    ];
    const pending = svc.ask(ask("відкрий налаштування"), "u1");
    // Stopped mid-answer: the prompt is out and the child is still writing.
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(svc.stop("u1")).toEqual({ ok: true });
    const r = await pending;
    expect(aborted).toBe(1);
    expect(r.stopped).toBe(true);
    expect(r.text).toBe("Відкриваю.");
    expect(r.actions).toEqual([]);
    expect(r.rejected).toEqual([]);
    // The child stays: the next question follows up in the same conversation.
    await svc.ask(ask("далі"), "u1");
    expect(spawned).toHaveLength(1);
    expect(stopped).toBe(0);
    expect(sent.map((s) => s.kind)).toEqual(["prompt", "followUp"]);
  });

  it("a stop with no turn running does nothing", async () => {
    const svc = make();
    expect(svc.stop("u1")).toEqual({ ok: true });
    turns = [reply('```kermanych-action\n{ "kind": "navigate", "place": "settings-project" }\n```')];
    const r = await svc.ask(ask("відкрий"), "u1");
    expect(aborted).toBe(0);
    expect(r.stopped).toBeUndefined();
    expect(r.actions).toEqual([{ kind: "navigate", place: "settings-project" }]);
  });
});
