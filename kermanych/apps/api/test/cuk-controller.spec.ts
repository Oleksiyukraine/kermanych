// apps/api/test/cuk-controller.spec.ts
// The ЦУК endpoint rebuilds the browser's digest before it reaches a prompt: images only
// (ЦУК has no file tools), every list capped with the cut added to its omitted count, and
// the conversation keyed by the guard's user, never by the body. Its answer is an NDJSON
// stream (http/assistant-stream.ts): deltas, then one reply or one error.
import { describe, it, expect } from "vitest";
import { BadRequestException } from "@nestjs/common";
import type { ApiErrorBody, AssistantStreamFrame, CukChatAsk, CukChatReply } from "@kermanych/core";
import { CukController } from "../src/http/cuk.controller";
import type { CukChatService } from "../src/cuk/cuk-chat.service";
import type { ChatSink } from "../src/assistant/rpc-chat-pool";
import { CodedError } from "../src/management/coded-error";
import type { StreamResponse } from "../src/http/assistant-stream";

async function refusal(run: () => Promise<unknown>): Promise<ApiErrorBody> {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse() as ApiErrorBody;
  }
  throw new Error("expected the call to be refused");
}

// A response that records what the stream wrote.
function streamRes() {
  const out = { status: 0, type: "", body: "", ended: false };
  const res: StreamResponse = {
    status: (c) => (out.status = c),
    setHeader: (n, v) => {
      if (n === "Content-Type") out.type = v;
    },
    flushHeaders: () => {},
    write: (chunk) => (out.body += chunk),
    end: () => (out.ended = true),
    get writableEnded() {
      return out.ended;
    },
    destroyed: false,
  };
  const frames = () => out.body.split("\n").filter(Boolean).map((l) => JSON.parse(l) as AssistantStreamFrame<CukChatReply>);
  return { res, out, frames };
}

type Play = (sink: ChatSink) => Promise<CukChatReply>;

function make(play?: Play) {
  const seen: { ask?: CukChatAsk; user?: string; reset?: string; stop?: string } = {};
  const chat = {
    ask: async (a: CukChatAsk, user: string, sink: ChatSink) => {
      seen.ask = a;
      seen.user = user;
      return play ? play(sink) : ({} as CukChatReply);
    },
    stop: (user: string) => ((seen.stop = user), { ok: true }),
    reset: async (user: string) => ((seen.reset = user), { ok: true }),
  } as unknown as CukChatService;
  const real = new CukController(chat);
  const stream = streamRes();
  const ctl = {
    ask: (b: CukChatAsk, req: typeof REQ) => real.ask(b, req, stream.res),
    stop: (req: typeof REQ) => real.stop(req),
    reset: (req: typeof REQ) => real.reset(req),
  };
  return { ctl, seen, stream };
}

const REQ = { user: { id: "u1" } };

const REPLY: CukChatReply = { text: "Готово.", actions: [], rejected: [], notices: [], ms: 5 };

describe("CukController — the conversation so far", () => {
  it("keeps the last 8 turns, each cut to 2000 characters, and drops what is not a turn", async () => {
    const { ctl, seen } = make();
    const turns = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `репліка ${i}` }));
    turns[9]!.text = "я".repeat(5000);
    const history = [...turns, { role: "system", text: "зайве" }, { role: "user", text: " " }, null] as unknown as CukChatAsk["history"];
    await ctl.ask(body({ history }), REQ);
    const got = seen.ask!.history!;
    expect(got.slice(0, 7).map((t) => t.text)).toEqual([2, 3, 4, 5, 6, 7, 8].map((i) => `репліка ${i}`));
    expect(got).toHaveLength(8);
    expect(got[7]).toEqual({ role: "assistant", text: `${"я".repeat(1999)}…` });
  });
});

const body = (over: Record<string, unknown> = {}): CukChatAsk =>
  ({
    text: "hi",
    context: { view: "agents", workspaces: [], projects: [], sessions: [], sessionsOmitted: 0, board: [], boardOmitted: 0, places: [] },
    ...over,
  }) as CukChatAsk;

describe("CukController", () => {
  it("keeps only image attachments", async () => {
    const { ctl, seen } = make();
    await ctl.ask(
      body({
        attachments: [
          { name: "shot.png", mimeType: "image/png", data: "QUJD" },
          { name: "plan.pdf", mimeType: "application/pdf", data: "QUJD" },
        ],
      }),
      REQ,
    );
    expect(seen.ask?.attachments).toEqual([{ name: "shot.png", mimeType: "image/png", data: "QUJD" }]);
    expect(seen.user).toBe("u1");
  });

  it("refuses a turn whose only files were documents", async () => {
    const { ctl } = make();
    const r = await refusal(() =>
      ctl.ask(body({ text: " ", attachments: [{ name: "plan.pdf", mimeType: "application/pdf", data: "QUJD" }] }), REQ),
    );
    expect(r.code).toBe("message_empty");
  });

  it("accepts an image with no words", async () => {
    const { ctl, seen } = make();
    await ctl.ask(body({ text: "", attachments: [{ name: "shot.png", mimeType: "image/png", data: "QUJD" }] }), REQ);
    expect(seen.ask?.text).toBe("");
    expect(seen.ask?.attachments).toHaveLength(1);
  });

  it("refuses a missing context", async () => {
    const { ctl } = make();
    expect((await refusal(() => ctl.ask(body({ context: undefined }), REQ))).code).toBe("section_context_missing");
  });

  it("caps every list and counts what the cap cut", async () => {
    const { ctl, seen } = make();
    const many = <T>(n: number, row: (i: number) => T) => Array.from({ length: n }, (_, i) => row(i));
    await ctl.ask(
      body({
        context: {
          view: "  agents  ",
          workspace: " Acme ",
          workspaces: many(60, (i) => ({ name: `w${i}`, role: "owner", selected: false })),
          projects: many(120, (i) => ({ name: `p${i}`, workspace: "Acme", bound: true, selected: false })),
          sessions: [
            ...many(90, (i) => ({ ref: `s${i}`, project: "p0", name: "n", kind: "agent", status: "thinking", waiting: false, archived: false })),
          ],
          sessionsOmitted: 5,
          board: many(70, (i) => ({ title: `t${i}`, project: "p0", status: "backlog", assignee: "" })),
          boardOmitted: 0,
          places: many(100, (i) => ({ id: `place${i}`, label: "L" })),
          notes: many(250, (i) => ({ text: `n${i}`, kind: "check", done: false })),
        },
      }),
      REQ,
    );
    const c = seen.ask!.context;
    expect(c.view).toBe("agents");
    expect(c.workspace).toBe("Acme");
    expect(c.project).toBeUndefined();
    expect(c.workspaces).toHaveLength(50);
    expect(c.projects).toHaveLength(100);
    expect(c.sessions).toHaveLength(80);
    expect(c.sessionsOmitted).toBe(15);
    expect(c.board).toHaveLength(60);
    expect(c.boardOmitted).toBe(10);
    expect(c.places).toHaveLength(80);
    expect(c.notes).toHaveLength(200);
  });

  it("drops rows it cannot print as fact", async () => {
    const { ctl, seen } = make();
    await ctl.ask(
      body({
        context: {
          view: "agents",
          workspaces: [{ name: "  " }, { name: "Acme", role: 3 }],
          projects: [{ name: "Альфа", bound: "yes" }],
          sessions: [
            { ref: "", status: "thinking" },
            { ref: "a1", status: "exploding" },
            { ref: "b2", project: "Альфа", name: "x", kind: "agent", status: "waiting_input", waiting: true, archived: false, preview: true },
          ],
          board: [{ title: "" }],
          places: [{ label: "без id" }],
        },
      }),
      REQ,
    );
    const c = seen.ask!.context;
    expect(c.workspaces).toEqual([{ name: "Acme", role: "", selected: false }]);
    expect(c.projects).toEqual([{ name: "Альфа", workspace: "", bound: false, selected: false }]);
    expect(c.sessions).toEqual([
      { ref: "b2", project: "Альфа", name: "x", kind: "agent", status: "waiting_input", waiting: true, archived: false, preview: true },
    ]);
    expect(c.board).toEqual([]);
    expect(c.places).toEqual([]);
    // No notes in the body = no workspace selected, which the prompt says in words.
    expect(c.notes).toBeUndefined();
    expect(c.sessionsOmitted).toBe(0);
  });

  it("caps the scheduled tasks and skills, drops unaddressable rows, and fills the clock", async () => {
    const { ctl, seen } = make();
    const many = <T>(n: number, row: (i: number) => T) => Array.from({ length: n }, (_, i) => row(i));
    await ctl.ask(
      body({
        context: {
          view: "agents",
          workspaces: [],
          projects: [],
          sessions: [],
          board: [],
          places: [],
          timeZone: "Europe/Kyiv",
          now: "2026-11-06T18:42+02:00",
          schedules: [
            { ref: "", name: "без ref", type: "reminder", when: "щодня о 19:00", enabled: true },
            { ref: "x1", name: "дивний", type: "cron", when: "?", enabled: true },
            ...many(60, (i) => ({ ref: `r${i}`, name: `t${i}`, type: "agent", projects: ["Альфа", "", 7, "Бета"], when: "щодня о 09:00", next: "2026-11-07T09:00", enabled: i % 2 === 0 })),
          ],
          skills: [" weekly-report ", "weekly-report", "", 7, ...many(120, (i) => `skill-${i}`)],
        },
      }),
      REQ,
    );
    const c = seen.ask!.context;
    expect(c.now).toBe("2026-11-06T18:42+02:00");
    expect(c.timeZone).toBe("Europe/Kyiv");
    // The two bad rows count toward the cap of 50 and are dropped.
    expect(c.schedules).toHaveLength(48);
    expect(c.schedules[0]).toEqual({ ref: "r0", name: "t0", type: "agent", projects: ["Альфа", "Бета"], when: "щодня о 09:00", next: "2026-11-07T09:00", enabled: true });
    expect(c.skills[0]).toBe("weekly-report");
    expect(new Set(c.skills).size).toBe(c.skills.length);
    expect(c.skills.length).toBeLessThanOrEqual(100);
  });

  it("rebuilds the setup rows, dropping what has no name", async () => {
    const { ctl, seen } = make();
    const context = body().context as object;
    await ctl.ask(
      body({
        context: {
          ...context,
          setup: [
            { project: "Альфа", done: 5, total: 7, checkedAt: "2026-12-26T08:00", missing: [{ label: "MCP", place: "ai-team:mcp", extra: 1 }, { label: "" }, { label: "Slack", optional: true }] },
            { project: " ", done: 1, total: 1, missing: [] },
          ],
        },
      }),
      REQ,
    );
    expect(seen.ask!.context.setup).toEqual([
      { project: "Альфа", done: 5, total: 7, checkedAt: "2026-12-26T08:00", missing: [{ label: "MCP", place: "ai-team:mcp" }, { label: "Slack", optional: true }] },
    ]);
  });

  it("rebuilds the tip rows, dropping what has no words", async () => {
    const { ctl, seen } = make();
    const context = body().context as object;
    const advice = [{ code: "remote", text: " Агенти чекали ", place: "settings:app-remote", extra: 1 }, { code: "native", text: "Спробуйте" }, { code: "minion" }];
    await ctl.ask(body({ context: { ...context, advice } }), REQ);
    expect(seen.ask!.context.advice).toEqual([{ code: "remote", text: "Агенти чекали", place: "settings:app-remote" }, { code: "native", text: "Спробуйте" }]);
  });

  // docs/specs/2027-01-02-cuk-work-state-digest.md, decisions 7 and 8.
  it("caps and rebuilds the findings, the plan, the members, the PRs and the last runs", async () => {
    const { ctl, seen } = make();
    const context = body().context as object;
    const session = { project: "Альфа", name: "x", kind: "agent", status: "in_review", waiting: false, archived: false };
    const schedule = { name: "Огляд", type: "agent", projects: [], when: "щодня", enabled: true };
    await ctl.ask(
      body({
        context: {
          ...context,
          findings: {
            rows: [
              { kind: "bug", title: "т".repeat(500), project: "Альфа", date: "2027-01-01", context: "apps/api/secret.ts:1", evidence: ["x"] },
              { kind: "gossip", title: "не тип" },
              { kind: "docs", title: " " },
              ...Array.from({ length: 30 }, (_, i) => ({ kind: "security", title: `s${i}`, project: "Бета", date: "2026-12-31" })),
            ],
            counts: { bug: 7, security: "багато", gossip: 3 },
          },
          plan: [
            { provider: "anthropic", windows: [{ label: "5 Hour", usedPercent: 62.5, resets: "2027-01-02T19:00", id: "5h" }, { label: "7 Day", usedPercent: 140 }, { label: "x", usedPercent: "12" }] },
            { provider: "openai", windows: [] },
          ],
          members: [" olia ", "", 7, ...Array.from({ length: 120 }, (_, i) => `m${i}`)],
          sessions: [
            { ...session, ref: "a1", pr: [{ number: 512, state: "open", ci: "failure", review: "changes_requested", comments: 2, conflict: true, waits: true, url: "https://x" }, { number: 7, repo: "Бета", state: "melted", ci: "purple" }, { number: "9" }] },
            { ...session, ref: "b2", pr: [] },
          ],
          schedules: [
            { ...schedule, ref: "r1", last: { at: "2027-01-02T03:00", status: "failed", reason: "Запуск завершився помилкою.", summary: "п".repeat(900), detail: "/Users/me" } },
            { ...schedule, ref: "r2", last: { at: "2027-01-02T03:00", status: "exploded" } },
          ],
        },
      }),
      REQ,
    );
    const c = seen.ask!.context;
    expect(c.findings!.rows).toHaveLength(18);
    expect(c.findings!.rows[0]).toEqual({ kind: "bug", title: "т".repeat(200), project: "Альфа", date: "2027-01-01" });
    // An unreadable count is at least what the rows show.
    expect(c.findings!.counts).toEqual({ bug: 7, security: 17, "tech-debt": 0, docs: 0 });
    expect(c.plan).toEqual([{ provider: "anthropic", windows: [{ label: "5 Hour", usedPercent: 62.5, resets: "2027-01-02T19:00" }, { label: "7 Day", usedPercent: 100 }] }]);
    expect(c.members!.slice(0, 2)).toEqual(["olia", "m0"]);
    expect(c.members!.length).toBeLessThanOrEqual(100);
    expect(c.sessions[0]!.pr).toEqual([
      { number: 512, state: "open", ci: "failure", review: "changes_requested", comments: 2, conflict: true, waits: true },
      { number: 7, repo: "Бета" },
    ]);
    expect(c.sessions[1]).not.toHaveProperty("pr");
    expect(c.schedules[0]!.last).toEqual({ at: "2027-01-02T03:00", status: "failed", reason: "Запуск завершився помилкою.", summary: "п".repeat(600) });
    expect(c.schedules[1]).not.toHaveProperty("last");
  });

  it("leaves the work state an older window does not send absent, not empty", async () => {
    const { ctl, seen } = make();
    await ctl.ask(body(), REQ);
    for (const key of ["findings", "plan", "members"]) expect(seen.ask!.context).not.toHaveProperty(key);
    // No open finding is an answer of its own.
    await ctl.ask(body({ context: { ...(body().context as object), findings: { rows: [], counts: {} } } }), REQ);
    expect(seen.ask!.context.findings).toEqual({ rows: [], counts: { bug: 0, security: 0, "tech-debt": 0, docs: 0 } });
  });

  it("gives a digest without a clock this machine's zone and time", async () => {
    const { ctl, seen } = make();
    await ctl.ask(body(), REQ);
    const c = seen.ask!.context;
    expect(c.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(c.now).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(c.schedules).toEqual([]);
    expect(c.skills).toEqual([]);
  });

  it("resets the caller's own conversation", async () => {
    const { ctl, seen } = make();
    expect(await ctl.reset(REQ)).toEqual({ ok: true });
    expect(seen.reset).toBe("u1");
  });

  it("stops the caller's own turn", () => {
    const { ctl, seen } = make();
    expect(ctl.stop(REQ)).toEqual({ ok: true });
    expect(seen.stop).toBe("u1");
  });

  it("streams the prose and the steps, then the reply", async () => {
    const { ctl, stream } = make(async (sink) => {
      sink.delta("Гото");
      sink.step("grep", "pricing");
      sink.delta("во.");
      return REPLY;
    });
    await ctl.ask(body(), REQ);
    expect(stream.out.status).toBe(200);
    expect(stream.out.type).toBe("application/x-ndjson; charset=utf-8");
    expect(stream.frames()).toEqual([
      { type: "delta", text: "Гото" },
      { type: "step", tool: "grep", target: "pricing" },
      { type: "delta", text: "во." },
      { type: "reply", reply: REPLY },
    ]);
    expect(stream.out.ended).toBe(true);
  });

  it("ends a stream that broke after it opened with an error frame", async () => {
    const { ctl, stream } = make(async (sink) => {
      sink.delta("Почав");
      throw new CodedError("assistant_no_reply_timeout", "асистент не відповів за 120 с", { seconds: 120 });
    });
    await ctl.ask(body(), REQ);
    expect(stream.frames()).toEqual([
      { type: "delta", text: "Почав" },
      { type: "error", code: "assistant_no_reply_timeout", message: "асистент не відповів за 120 с", params: { seconds: 120 } },
    ]);
    expect(stream.out.ended).toBe(true);
  });

  it("relays a failure before the first frame as the HTTP error it always was", async () => {
    const { ctl, stream } = make(async () => {
      throw new CodedError("omp_launch_timeout", "не вдалося запустити omp за 30 с", { seconds: 30 });
    });
    expect((await refusal(() => ctl.ask(body(), REQ))).code).toBe("omp_launch_timeout");
    expect(stream.out.body).toBe("");
  });
});
