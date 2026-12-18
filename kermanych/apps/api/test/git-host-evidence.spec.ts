// «Знімки агента» (docs/specs/2026-12-18-agent-screenshots.md, decision 5): each adapter puts the
// marked screenshots on the pull request as one document and uploads only what it has not yet.
import { afterEach, describe, expect, it, vi } from "vitest";
import { evidenceMarkdown, type PullRef } from "@kermanych/core";
import { GitHostRefusal, type EvidenceShot } from "../src/git-host/git-host";
import { GithubHost } from "../src/git-host/github";
import { GitlabHost } from "../src/git-host/gitlab";
import { BitbucketHost } from "../src/git-host/bitbucket";

type Call = { method: string; url: URL; body: unknown };
let calls: Call[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// `routes` maps "METHOD origin+path" to an answer; anything else is a 404.
function stub(routes: Record<string, (u: URL, body: unknown) => Response>): void {
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, url: u, body });
    const route = routes[`${method} ${u.origin}${u.pathname}`];
    return route ? route(u, body) : json({ message: "Not Found" }, 404);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const shot = (name: string, caption: string): EvidenceShot => ({ name, caption, bytes: Buffer.from(`png:${name}`), mimeType: "image/png" });
const A = shot("aaaaaaaaaaaaaaaa.png", "До: порожній список");
const B = shot("bbbbbbbbbbbbbbbb.png", "Після: список із даними");

describe("GithubHost.publishEvidence", () => {
  const REF: PullRef = { provider: "github", host: "github.com", path: "o/r", number: 7 };
  const SHA = "c".repeat(40);
  const routes = (): Record<string, (u: URL, body: unknown) => Response> => ({
    "GET https://api.github.com/repos/o/r/pulls/7": () => json({ head: { sha: SHA }, base: { repo: { id: 42 } } }),
    "POST https://api.github.com/repositories/42/pulls/7/artifacts/attachment-uploads": (_u, body) => json({ upload_token: `tok-${(body as { name: string }).name}` }, 201),
    "POST https://uploads.github.com/user-attachments/assets": (u) => json({ url: `https://github.com/user-attachments/assets/${u.searchParams.get("name")}` }, 201),
    "PUT https://api.github.com/repos/o/r/pulls/7/artifacts/Screenshots": () => json({ number: 3 }, 201),
  });

  it("reserves and uploads each new shot, then saves the artifact on the PR's head commit", async () => {
    stub(routes());
    const pub = await new GithubHost("t").publishEvidence(REF, [A, B], { urls: { [A.name]: "https://known/a.png" } });
    const bUrl = `https://github.com/user-attachments/assets/${B.name}`;
    expect(pub).toEqual({ url: "https://github.com/o/r/pull/7/artifacts/3", urls: { [A.name]: "https://known/a.png", [B.name]: bUrl } });
    // Only B is new: one reservation, one upload, against the base repository with its token.
    const reserve = calls.filter((c) => c.url.pathname.endsWith("/attachment-uploads"));
    expect(reserve.map((c) => c.body)).toEqual([{ name: B.name, size: B.bytes.length, content_type: "image/png" }]);
    const upload = calls.find((c) => c.url.origin === "https://uploads.github.com")!;
    expect(Object.fromEntries(upload.url.searchParams)).toEqual({ name: B.name, content_type: "image/png", repository_id: "42", upload_token: `tok-${B.name}` });
    expect(Buffer.from(upload.body as Uint8Array)).toEqual(B.bytes);
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.body).toEqual({
      type: "generic",
      body: evidenceMarkdown([{ caption: A.caption, url: "https://known/a.png" }, { caption: B.caption, url: bUrl }], false),
      commit_oid: SHA,
    });
  });

  it("a 404 from the artifacts API says the preview is off for the token's account", async () => {
    const r = routes();
    delete r["PUT https://api.github.com/repos/o/r/pulls/7/artifacts/Screenshots"];
    stub(r);
    const err = await new GithubHost("t").publishEvidence(REF, [A], { urls: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHostRefusal);
    expect((err as Error).message).toMatch(/Feature preview → «Pull Request Artifacts»/);
  });
});

describe("GitlabHost.publishEvidence", () => {
  const HOST = "gitlab.example.org";
  const REF: PullRef = { provider: "gitlab", host: HOST, path: "g/r", number: 3 };
  const P = `https://${HOST}/api/v4/projects/g%2Fr`;

  it("uploads new shots to the project and writes one MR comment, edited in place afterwards", async () => {
    stub({
      [`POST ${P}/uploads`]: (_u, body) => json({ url: `/uploads/s3cr3t/${((body as FormData).get("file") as File).name}` }, 201),
      [`POST ${P}/merge_requests/3/notes`]: () => json({ id: 77 }, 201),
      [`PUT ${P}/merge_requests/3/notes/77`]: () => json({ id: 77 }),
    });
    const h = new GitlabHost(HOST, "t");
    const first = await h.publishEvidence(REF, [A], { urls: {} });
    expect(first).toEqual({ url: `https://${HOST}/g/r/-/merge_requests/3#note_77`, urls: { [A.name]: `/uploads/s3cr3t/${A.name}` }, comment: 77 });
    const second = await h.publishEvidence(REF, [A, B], { urls: first.urls, comment: 77 });
    expect(second.comment).toBe(77);
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "POST /api/v4/projects/g%2Fr/uploads",
      "POST /api/v4/projects/g%2Fr/merge_requests/3/notes",
      "POST /api/v4/projects/g%2Fr/uploads",
      "PUT /api/v4/projects/g%2Fr/merge_requests/3/notes/77",
    ]);
    expect((calls[3]!.body as { body: string }).body).toBe(
      evidenceMarkdown([{ caption: A.caption, url: `/uploads/s3cr3t/${A.name}` }, { caption: B.caption, url: `/uploads/s3cr3t/${B.name}` }], true),
    );
  });

  it("writes a fresh comment when the old one was deleted", async () => {
    stub({ [`POST ${P}/merge_requests/3/notes`]: () => json({ id: 78 }, 201) });
    const pub = await new GitlabHost(HOST, "t").publishEvidence(REF, [A], { urls: { [A.name]: "/uploads/x/a.png" }, comment: 77 });
    expect(pub.comment).toBe(78);
  });
});

describe("BitbucketHost.publishEvidence", () => {
  const REF: PullRef = { provider: "bitbucket", host: "bitbucket.org", path: "ws/repo", number: 4 };
  const API = "https://api.bitbucket.org/2.0/repositories/ws/repo";

  it("keeps each new shot as a repository download and writes one PR comment linking them", async () => {
    stub({
      [`POST ${API}/downloads`]: () => new Response(null, { status: 201 }),
      [`POST ${API}/pullrequests/4/comments`]: () => json({ id: 9, content: { raw: "" }, links: { html: { href: "https://bitbucket.org/ws/repo/pull-requests/4/_/diff#comment-9" } } }, 201),
    });
    const pub = await new BitbucketHost("t").publishEvidence(REF, [A], { urls: {} });
    const url = `https://bitbucket.org/ws/repo/downloads/kermanych-${A.name}`;
    expect(pub).toEqual({ url: "https://bitbucket.org/ws/repo/pull-requests/4/_/diff#comment-9", urls: { [A.name]: url }, comment: 9 });
    expect(((calls[0]!.body as FormData).get("files") as File).name).toBe(`kermanych-${A.name}`);
    expect(calls[1]!.body).toEqual({ content: { raw: evidenceMarkdown([{ caption: A.caption, url }], true) } });
  });
});
