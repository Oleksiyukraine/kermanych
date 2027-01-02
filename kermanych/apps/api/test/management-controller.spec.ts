// apps/api/test/management-controller.spec.ts
// The HTTP boundary carries a stable `code` (+ `params`) on every refusal so the UI can
// re-render it in the operator's locale, while keeping the Ukrainian sentence as `message`
// — the fallback a build that does not know the code still shows. Two paths reach the body:
// the controller's own validations (which throw `badRequest`) and a `CodedError` a service
// throws, relayed unchanged.
import { describe, it, expect } from "vitest";
import { BadRequestException } from "@nestjs/common";
import type { ApiErrorBody, ManagementChatAsk, ReleaseNotesAsk } from "@kermanych/core";
import { ManagementController } from "../src/http/management.controller";
import { CodedError } from "../src/management/coded-error";
import type { ManagementChatService } from "../src/management/management-chat.service";
import type { ReleaseNotesService } from "../src/management/release-notes.service";
import type { StreamResponse } from "../src/http/assistant-stream";

// The body Nest attaches to the 400. `getResponse()` is the object `badRequest` built.
async function refusal(run: () => Promise<unknown>): Promise<ApiErrorBody> {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse() as ApiErrorBody;
  }
  throw new Error("expected the call to be refused");
}

// The chat answer is an NDJSON stream (http/assistant-stream.ts); these tests read what reached
// the service and the refusals, so the response only has to accept the frames.
const nullRes = (): StreamResponse => ({
  status: () => {},
  setHeader: () => {},
  flushHeaders: () => {},
  write: () => {},
  end: () => {},
  writableEnded: false,
  destroyed: false,
});

function make(over: { chat?: Partial<ManagementChatService>; releases?: Partial<ReleaseNotesService> } = {}) {
  const chat = { ask: async () => ({}), stop: () => ({ ok: true }), reset: async () => ({ ok: true }), ...over.chat } as unknown as ManagementChatService;
  const releases = { generate: async () => ({}), authors: async () => ({ authors: [] }), ...over.releases } as unknown as ReleaseNotesService;
  const ctl = new ManagementController(chat, releases);
  const ask = ctl.ask.bind(ctl);
  return Object.assign(ctl, { ask: (b: ManagementChatAsk, req: typeof REQ) => ask(b, req, nullRes()) });
}

const chatAsk = (over: Partial<ManagementChatAsk> = {}): ManagementChatAsk =>
  ({ conversationId: "c1", workspaceId: "w1", workspaceProjects: [], text: "hi", context: { workspaceName: "A", section: "s", risks: [] }, ...over }) as ManagementChatAsk;

// What the global guard attaches: the acting user decides whose Jira token the chat's tools sign with.
const REQ = { user: { id: "u1" } };

const relAsk = (over: Partial<ReleaseNotesAsk> = {}): ReleaseNotesAsk =>
  ({ sources: [{ projectId: "p1", branch: "main" }], workspaceName: "A", rangeFrom: "2026-08-01", rangeTo: "2026-08-31", ...over }) as ReleaseNotesAsk;

describe("ManagementController — the conversation so far", () => {
  it("hands the service bounded turns, never the body's own list", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {} as never) } });
    const history = Array.from({ length: 10 }, (_, i) => ({ role: "user" as const, text: `${i}`.repeat(3000), extra: 1 }));
    await ctl.ask(chatAsk({ history }), REQ);
    expect(seen?.history).toHaveLength(8);
    expect(seen?.history?.[0]).toEqual({ role: "user", text: `${"2".repeat(1999)}…` });
    await ctl.ask(chatAsk({ history: "junk" as never }), REQ);
    expect(seen?.history).toEqual([]);
  });
});

describe("ManagementController — chat validations", () => {
  it("codes a missing conversationId", async () => {
    const body = await refusal(() => make().ask(chatAsk({ conversationId: "" }), REQ));
    expect(body.code).toBe("conversation_id_missing");
    expect(body.message).toBe("не вказано розмову (conversationId)");
  });
  it("codes a blank message", async () => {
    expect((await refusal(() => make().ask(chatAsk({ text: "  " }), REQ))).code).toBe("message_empty");
  });
  it("codes a missing workspace", async () => {
    expect((await refusal(() => make().ask(chatAsk({ workspaceId: "" }), REQ))).code).toBe("workspace_missing");
  });
  it("codes a missing section context", async () => {
    expect((await refusal(() => make().ask(chatAsk({ context: undefined as never }), REQ))).code).toBe("section_context_missing");
  });
  it("codes a missing conversationId on reset", async () => {
    expect((await refusal(() => make().reset({ conversationId: "" }))).code).toBe("conversation_id_missing");
  });

  // Files without words ARE a turn («ось документ» often has none), while the caps are
  // refusals rather than silent drops — a dropped attachment is context the operator is
  // actively relying on.
  it("accepts a turn of files alone and hands the sanitized list to the service", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as never });
    await ctl.ask(chatAsk({ text: "", attachments: [{ name: " report.pdf ", mimeType: "application/pdf", data: "QUJD" }] }), REQ);
    expect(seen?.attachments).toEqual([{ name: "report.pdf", mimeType: "application/pdf", data: "QUJD" }]);
  });
  it("codes an oversized attachment", async () => {
    const big = { name: "big.pdf", mimeType: "application/pdf", data: "x".repeat(Math.ceil((20 * 1024 * 1024 * 4) / 3) + 1) };
    const body = await refusal(() => make().ask(chatAsk({ attachments: [big] }), REQ));
    expect(body.code).toBe("attachment_too_large");
    expect(body.params).toEqual({ name: "big.pdf" });
  });
  it("codes too many attachments", async () => {
    const one = { name: "a.pdf", mimeType: "application/pdf", data: "QQ==" };
    const body = await refusal(() => make().ask(chatAsk({ attachments: Array.from({ length: 11 }, () => one) }), REQ));
    expect(body.code).toBe("attachments_too_many");
    expect(body.params).toEqual({ count: 11, max: 10 });
  });
});

describe("ManagementController — release-notes validations", () => {
  it("codes a missing project", async () => {
    expect((await refusal(() => make().releaseNotes(relAsk({ sources: [] })))).code).toBe("project_missing");
    expect((await refusal(() => make().releaseNotes(relAsk({ sources: [{ projectId: " ", branch: "main" }] })))).code).toBe(
      "project_missing",
    );
  });
  // Every source is checked: a second project without a branch refuses the whole note
  // rather than generating one about the first project alone.
  it("codes a missing branch on any source", async () => {
    const sources = [
      { projectId: "p1", branch: "dev" },
      { projectId: "p2", branch: "" },
    ];
    expect((await refusal(() => make().releaseNotes(relAsk({ sources })))).code).toBe("branch_missing");
  });
  it("codes a project named twice", async () => {
    const sources = [
      { projectId: "p1", branch: "dev" },
      { projectId: "p1", branch: "main" },
    ];
    expect((await refusal(() => make().releaseNotes(relAsk({ sources })))).code).toBe("project_duplicate");
  });
  it("hands the service every source, trimmed, in the order given", async () => {
    let seen: ReleaseNotesAsk | undefined;
    const ctl = make({ releases: { generate: async (a: ReleaseNotesAsk) => ((seen = a), {}) } as never });
    const sources = [
      { projectId: " p2 ", branch: " main " },
      { projectId: "p1", branch: "dev" },
    ];
    await ctl.releaseNotes(relAsk({ sources }));
    expect(seen?.sources).toEqual([
      { projectId: "p2", branch: "main" },
      { projectId: "p1", branch: "dev" },
    ]);
  });
  it("codes a malformed period", async () => {
    expect((await refusal(() => make().releaseNotes(relAsk({ rangeFrom: "nope" })))).code).toBe("period_format_invalid");
  });
  it("codes a reversed period", async () => {
    const body = await refusal(() => make().releaseNotes(relAsk({ rangeFrom: "2026-08-31", rangeTo: "2026-08-01" })));
    expect(body.code).toBe("period_start_after_end");
  });
  // A misspelt layout must not quietly fall back to the by-topic document.
  it("codes an unknown grouping", async () => {
    const body = await refusal(() => make().releaseNotes(relAsk({ groupBy: "team" as never })));
    expect(body).toMatchObject({ code: "group_by_invalid", params: { allowed: "topic | person" } });
  });
  // A picked list of people only means something per person; a by-topic note names nobody,
  // so dropping the list silently would hand back a document about everyone.
  it("codes people picked for a by-topic note, or an empty pick", async () => {
    expect((await refusal(() => make().releaseNotes(relAsk({ authors: ["Оля"] })))).code).toBe("authors_need_person");
    expect((await refusal(() => make().releaseNotes(relAsk({ groupBy: "person", authors: [] })))).code).toBe("authors_invalid");
    expect((await refusal(() => make().releaseNotes(relAsk({ groupBy: "person", authors: [" "] })))).code).toBe("authors_invalid");
  });
  it("hands the service the picked people, trimmed and once each", async () => {
    let seen: ReleaseNotesAsk | undefined;
    const ctl = make({ releases: { generate: async (a: ReleaseNotesAsk) => ((seen = a), {}) } as never });
    await ctl.releaseNotes(relAsk({ groupBy: "person", authors: [" Оля ", "Петро", "Оля"] }));
    expect(seen?.authors).toEqual(["Оля", "Петро"]);
  });
  // The people picker reads the same history the note will, so it refuses the same input.
  it("refuses the authors ask exactly like the note's projects and period", async () => {
    expect((await refusal(() => make().releaseNotesAuthors(relAsk({ rangeFrom: "nope" })))).code).toBe("period_format_invalid");
    const body = await refusal(() =>
      make({ releases: { authors: async () => Promise.reject(new CodedError("project_not_bound", "x", { project: "Альфа" })) } as never })
        .releaseNotesAuthors(relAsk()),
    );
    expect(body).toMatchObject({ code: "project_not_bound", params: { project: "Альфа" } });
  });
});

describe("ManagementController — CodedError relay", () => {
  it("relays a service CodedError's code, params and message onto the body", async () => {
    const controller = make({
      releases: {
        generate: async () => {
          throw new CodedError("branch_not_in_repo", "гілки «main» немає в локальному репозиторії", { branch: "main" });
        },
      },
    });
    const body = await refusal(() => controller.releaseNotes(relAsk()));
    expect(body.code).toBe("branch_not_in_repo");
    expect(body.params).toEqual({ branch: "main" });
    expect(body.message).toBe("гілки «main» немає в локальному репозиторії");
  });

  it("relays a chat CodedError (e.g. a turn timeout) onto the body", async () => {
    const controller = make({
      chat: {
        ask: async () => {
          throw new CodedError("assistant_no_reply_timeout", "асистент не відповів за 600 с", { seconds: 600 });
        },
      },
    });
    const body = await refusal(() => controller.ask(chatAsk(), REQ));
    expect(body.code).toBe("assistant_no_reply_timeout");
    expect(body.params).toEqual({ seconds: 600 });
  });
});

describe("ManagementController — «Зупинити»", () => {
  it("stops the named conversation and refuses an unnamed one", async () => {
    let stopped: string | undefined;
    const ctl = make({ chat: { stop: (id: string) => ((stopped = id), { ok: true as const }) } });
    expect(ctl.stop({ conversationId: " management:w1 " })).toEqual({ ok: true });
    expect(stopped).toBe("management:w1");
    expect((await refusal(async () => ctl.stop({}))).code).toBe("conversation_id_missing");
  });
});

describe("ManagementController — capacity context", () => {
  it("rebuilds the capacity digest with caps and drops a malformed one", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    const weeks = Array.from({ length: 20 }, (_, i) => ({ week: `2026-01-${String(i + 1).padStart(2, "0")}`, capacityH: 40, plannedH: -3, loggedH: 1.26 }));
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "s",
        risks: [],
        members: [],
        capacity: {
          from: "2026-08-17",
          to: "2026-10-11",
          hoursPerDay: 8,
          team: weeks,
          persons: [{ name: " Марина ", weeks, openIssues: 2.7, unscheduled: -1, overdue: 1 }, { name: 7 }],
          unscheduled: 1,
          overdue: "x",
        },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    const c = seen!.context.capacity!;
    expect(c.team).toHaveLength(12);
    expect(c.team[0]).toEqual({ week: "2026-01-01", capacityH: 40, plannedH: 0, loggedH: 1.3 });
    expect(c.persons).toHaveLength(2);
    expect(c.persons[0]).toMatchObject({ name: "Марина", openIssues: 2, unscheduled: 0, overdue: 1 });
    expect(c.persons[1]).toMatchObject({ name: "", weeks: [] });
    expect(c.overdue).toBe(0);

    await ctl.ask(chatAsk({ context: { workspaceName: "A", section: "s", risks: [], members: [], capacity: { from: "не дата" } } as unknown as ManagementChatAsk["context"] }), REQ);
    expect("capacity" in seen!.context).toBe(false);
  });
});

describe("ManagementController — home context", () => {
  it("rebuilds the home digest field by field and drops junk rows", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "s",
        risks: [],
        members: [],
        home: {
          tiles: [{ id: " todo ", w: 2.9, h: -1 }, { id: "" }, "junk"],
          todo: [
            { text: "перший", kind: "number", done: true },
            { kind: "check" }, // no text → dropped
            { text: "другий", kind: "ghost", done: true }, // unknown kind → check
          ],
          tasksToday: [
            { name: " Оля ", tasks: [{ key: " K-1 ", summary: "s", overdue: "yes" }, { key: "" }] },
            { name: "порожня", tasks: [] }, // a person with no valid tasks is dropped
          ],
          releases: [{ title: " R1 ", projectName: "P", createdAt: "2026-01-01" }, { title: "" }],
        },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    const h = seen!.context.home!;
    expect(h.tiles).toEqual([{ id: "todo", w: 2, h: 1 }]);
    expect(h.todo).toEqual([
      { text: "перший", kind: "number", done: true },
      { text: "другий", kind: "check", done: true },
    ]);
    expect(h.tasksToday).toEqual([{ name: "Оля", tasks: [{ key: "K-1", summary: "s", overdue: false }] }]);
    expect(h.releases).toEqual([{ title: "R1", projectName: "P", createdAt: "2026-01-01" }]);
  });

  it("omits home entirely when the client sent none or junk", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk(), REQ);
    expect("home" in seen!.context).toBe(false);
    await ctl.ask(chatAsk({ context: { workspaceName: "A", section: "s", risks: [], members: [], home: "junk" } as unknown as ManagementChatAsk["context"] }), REQ);
    expect("home" in seen!.context).toBe(false);
  });
});

describe("ManagementController — own board context", () => {
  const card = { ref: "3f9a0c1d", title: "Експорт", project: "UI", status: "thinking", assignee: "olya" };
  async function boardOf(board: unknown) {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({ context: { workspaceName: "A", section: "s", risks: [], members: [], board } as unknown as ManagementChatAsk["context"] }), REQ);
    return seen!.context;
  }

  it("rebuilds each card, cuts long text and drops the rows no action could name", async () => {
    const { board } = await boardOf({
      rows: [
        { ...card, extra: 1 },
        { ...card, ref: "aaaaaaaa", title: `перший\n- bbbbbbbb · ${"я".repeat(400)}`, assignee: undefined },
        { ...card, ref: "" },
        { ...card, title: " " },
        { ...card, status: "blocked" },
        "junk",
      ],
      omitted: 3.7,
      older: true,
    });
    expect(board!.rows).toHaveLength(2);
    expect(board!.rows[0]).toEqual(card);
    // A line break in a title must not open a row of its own in the prompt.
    expect(board!.rows[1]!.title).toMatch(/^перший - bbbbbbbb · я+$/);
    expect(board!.rows[1]!.title).toHaveLength(200);
    expect(board!.rows[1]!.assignee).toBe("");
    expect(board).toMatchObject({ omitted: 3, older: true });
  });

  it("caps the rows at sixty and counts what it cut", async () => {
    const { board } = await boardOf({ rows: Array.from({ length: 75 }, () => card), omitted: 10 });
    expect(board!.rows).toHaveLength(60);
    expect(board!.omitted).toBe(25);
  });

  it("keeps an empty board apart from one that was not sent", async () => {
    expect((await boardOf({ rows: [], omitted: 0 })).board).toEqual({ rows: [], omitted: 0 });
    for (const none of [undefined, "junk", { omitted: 4 }]) expect("board" in (await boardOf(none))).toBe(false);
  });
});

// The retrieved documentation block is the whole point of the RAG feature: the browser
// embeds the question, searches, and sends the passages so the assistant answers from them
// instead of grepping. It travels in `context` like capacity and home — and a context field
// the controller forgets to rebuild is silently dropped, which looks exactly like a feature
// that "answers slowly" rather than one that never received its fragments.
describe("ManagementController — documentation context", () => {
  const fragment = {
    folder: "docs",
    path: "board.md",
    headingPath: "# Дошка › ## Колонки",
    startLine: 12,
    endLine: 30,
    content: "Колонки дошки налаштовуються у воркспейсі.",
  };

  it("hands the retrieved documentation fragments to the service", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "management-docs",
        risks: [],
        members: [],
        docs: { status: "ok", projectName: "kermanych", fragments: [fragment] },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    const d = seen!.context.docs!;
    expect(d.status).toBe("ok");
    expect(d.projectName).toBe("kermanych");
    expect(d.fragments).toEqual([fragment]);
  });

  it("keeps the not-indexed status, which the prompt turns into «індексу ще немає»", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "management-docs",
        risks: [],
        members: [],
        docs: { status: "not-indexed", projectName: "kermanych", fragments: [] },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    expect(seen!.context.docs).toEqual({ status: "not-indexed", projectName: "kermanych", fragments: [] });
  });

  it("passes the lag of the index on, rebuilt, and drops one that is not a count", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    const send = async (behind: unknown) => {
      await ctl.ask(chatAsk({
        context: {
          workspaceName: "A", section: "management-docs", risks: [], members: [],
          docs: { status: "ok", projectName: "kermanych", fragments: [], behind },
        } as unknown as ManagementChatAsk["context"],
      }), REQ);
      return seen!.context.docs!.behind;
    };
    expect(await send({ files: 3, updating: true, extra: "x" })).toEqual({ files: 3, updating: true });
    expect(await send({ files: "багато", updating: true })).toBeUndefined();
  });

  it("drops a malformed block rather than printing half a fragment as fact", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "management-docs",
        risks: [],
        members: [],
        docs: { status: "нізвідки", projectName: "kermanych", fragments: [fragment] },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    expect("docs" in seen!.context).toBe(false);
  });

  it("caps how many fragments a client can put into the prompt", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "management-docs",
        risks: [],
        members: [],
        docs: { status: "ok", projectName: "kermanych", fragments: Array.from({ length: 80 }, () => fragment) },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    expect(seen!.context.docs!.fragments).toHaveLength(24);
  });

  it("drops fragments that are not whole, keeping the ones that are", async () => {
    let seen: ManagementChatAsk | undefined;
    const ctl = make({ chat: { ask: async (a: ManagementChatAsk) => ((seen = a), {}) } as Partial<ManagementChatService> });
    await ctl.ask(chatAsk({
      context: {
        workspaceName: "A",
        section: "management-docs",
        risks: [],
        members: [],
        docs: {
          status: "fulltext",
          projectName: "kermanych",
          fragments: [fragment, { folder: "docs", path: "", headingPath: "x", startLine: 1, endLine: 2, content: "y" }, { path: 7 }],
        },
      } as unknown as ManagementChatAsk["context"],
    }), REQ);
    const d = seen!.context.docs!;
    expect(d.status).toBe("fulltext");
    expect(d.fragments).toEqual([fragment]);
  });
});
