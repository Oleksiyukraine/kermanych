// «Перенесення фічі» (docs/specs/2026-12-15-feature-port-guide.md): a card whose session reads the
// source workspace's code without a branch and answers with an anonymised guide for building the
// same feature in another client's project. This module owns the card's mark, the texts the launch
// builds, the word check over a guide (decision 5) and the model review's prompt and parser
// (decision 6). Pure: no fs, no git.

import { checkoutLine, type CheckoutState } from "./investigation";
import type { ResearchProject } from "./research";

// The card is marked by the existing text column `tasks.kind`; no migration.
export const FEATURE_PORT_CARD_KIND = "feature-port";

// The method and the guide's form live in this default skill, resolved by name, so a repository,
// project or workspace skill of the same name wins. Every feature-port launch pastes it.
export const FEATURE_PORT_SKILL = "feature-port-guide";

// The tool the agent hands every version of the guide over with (decision 4). It rides
// Kermanych's MCP server beside `report_finding`, and «Лог» renders its call as the guide.
export const PORT_GUIDE_TOOL = "submit_port_guide";

export function isFeaturePortCard(task: { kind?: string } | undefined): boolean {
  return task?.kind === FEATURE_PORT_CARD_KIND;
}

/** The `port-guide` instruction's holes. */
export function featurePortHoles(task: string, checkout: CheckoutState | undefined): Record<string, string> {
  return { task, checkout: checkout ? checkoutLine(checkout) : "The project's checkout state could not be read." };
}

// The system append of a feature-port session: its role and rules, and the workspace's other bound
// projects it may read (decision 2) — the list «Дослідження» gets. Rides every spawn and wake, so the
// role survives resumes and `/compact`.
export function featurePortAppend(own: ResearchProject, others: readonly ResearchProject[]): string {
  const lines = [
    `This conversation is «Перенесення фічі» (a feature port) in the project «${own.name}», whose repository is at \`${own.localRepoPath}\` (your working directory).`,
    "You write a guide that lets an agent in ANOTHER client's project build a feature this workspace already has, without learning anything about this workspace. You read; you never change anything.",
  ];
  if (others.length)
    lines.push(
      "You may also read the code of these other projects of the same workspace, by their absolute paths:",
      ...others.map((p) => `- «${p.name}»: \`${p.localRepoPath}\``),
    );
  lines.push(
    "You have no tools that change files, and none should be attempted.",
    `Hand every version of the guide over with \`${PORT_GUIDE_TOOL}\`, the whole text each time, never as a plain answer: Kermanych checks it for names of this workspace and shows the operator «Створити задачу →» under it. Other answers (questions, what the operator has to do) stay plain text.`,
  );
  return lines.join("\n");
}

// ── The guide ───────────────────────────────────────────────────────────────

// The longest guide a call takes. The two real guides were 24k and 51k characters; a card's
// description carries the whole text.
export const PORT_GUIDE_MAX = 200_000;

/** The guide's title: its first Markdown heading, else the first non-empty line, at most 120 characters. */
export function portGuideTitle(markdown: string): string {
  const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/m.exec(markdown)?.[1];
  const line = heading ?? markdown.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

// ── The word check (decision 5) ─────────────────────────────────────────────

/** Where an identifying word came from, for the section's explanation. */
export type IdentifyingSource = "workspace" | "project" | "remote" | "folder" | "manifest" | "host" | "member";
export type IdentifyingTerm = { term: string; source: IdentifyingSource };

/** One identifying word found in a guide: how often, and under which headings («» for the top). */
export type LeakHit = { term: string; source: IdentifyingSource; count: number; headings: string[] };

// Names too generic to identify anybody: a project called «BE» or «admin» would hit every guide.
const GENERIC = new Set(
  [
    "api", "app", "apps", "web", "www", "admin", "backend", "back-end", "frontend", "front-end", "server", "client",
    "landing", "mobile", "extension", "simulator", "dashboard", "service", "services", "core", "common", "shared",
    "main", "dev", "docs", "test", "tests", "demo", "site", "website", "portal", "platform", "kb", "knowledge-base",
    "monorepo", "root", "src", "lib", "ui", "cms", "crm", "bot", "worker", "workers", "infra", "database", "db",
    "localhost", "example", "project", "projects", "repo", "repository", "workspace",
  ].map(squash),
);

// Hosts of public services a guide may name freely (an SDK's endpoint, a docs page).
const PUBLIC_HOST_SUFFIXES = [
  "github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org", "npmjs.com", "npmjs.org", "yarnpkg.com",
  "googleapis.com", "google.com", "gstatic.com", "googleusercontent.com", "amazonaws.com", "aws.amazon.com",
  "cloudfront.net", "azure.com", "windows.net", "microsoft.com", "supabase.co", "supabase.com", "vercel.app",
  "vercel.com", "netlify.app", "herokuapp.com", "openai.com", "anthropic.com", "voyageai.com", "mongodb.net",
  "mongodb.com", "redis.io", "sentry.io", "posthog.com", "stripe.com", "twilio.com", "sendgrid.net", "slack.com",
  "atlassian.net", "cloudflare.com", "firebaseio.com", "firebase.google.com", "docker.io", "docker.com",
  "localhost", "example.com", "example.org", "test", "local", "internal",
];

/** Lower-cased with every `-`, `_`, `.`, space and other separator removed: `Platinum-Commerce` → `platinumcommerce`. */
function squash(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (/^\d+(\.\d+){3}$/.test(h)) return true;
  return PUBLIC_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

/** `owner` and `repo` of a git remote URL (https or ssh), or undefined. */
export function remoteParts(url: string): { owner: string; repo: string } | undefined {
  const m = /[:/]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? { owner: m[1]!, repo: m[2]! } : undefined;
}

/** The host names an env file's values point at (`https://api.acme.io/v1` → `api.acme.io`); never the values themselves. */
export function envHosts(content: string): string[] {
  const hosts = new Set<string>();
  for (const line of content.split("\n")) {
    const value = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/.exec(line)?.[1];
    if (!value) continue;
    for (const m of value.matchAll(/(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^\s@/'"]+@)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?=[:/'"\s]|$)/gi)) hosts.add(m[1]!.toLowerCase());
  }
  return [...hosts];
}

/** The `name` a root manifest declares: package.json, composer.json, pyproject.toml, Cargo.toml, go.mod's module. */
export function manifestName(file: string, content: string): string | undefined {
  const base = file.split("/").pop() ?? file;
  try {
    if (base === "package.json" || base === "composer.json") {
      const parsed: unknown = JSON.parse(content);
      const name = parsed && typeof parsed === "object" && "name" in parsed ? parsed.name : undefined;
      return typeof name === "string" ? name : undefined;
    }
  } catch {
    return undefined;
  }
  if (base === "pyproject.toml" || base === "Cargo.toml") return /^\s*name\s*=\s*["']([^"']+)["']/m.exec(content)?.[1];
  if (base === "go.mod") return /^\s*module\s+(\S+)/m.exec(content)?.[1];
  return undefined;
}

/** What the check gathers about the source workspace, before it is turned into words. */
export type IdentifyingFacts = {
  workspace?: string;
  projects: string[];
  remotes: string[];
  folders: string[];
  manifests: string[];
  hosts: string[];
  members: { name?: string; email?: string }[];
};

/**
 * The words that identify the source (decision 5), unique by their squashed form, the generic and
 * short ones dropped. A scoped package (`@acme/web`) gives its scope and its name; a host gives
 * itself and its registrable part's label (`admin.dev.acme.io` → `admin.dev.acme.io`, `acme`); a
 * member gives their name and the local part of their e-mail.
 */
export function identifyingTerms(facts: IdentifyingFacts): IdentifyingTerm[] {
  const out = new Map<string, IdentifyingTerm>();
  const add = (raw: string | undefined, source: IdentifyingSource) => {
    const term = raw?.trim();
    if (!term) return;
    const key = squash(term);
    if (key.length <= 3 || GENERIC.has(key) || out.has(key)) return;
    out.set(key, { term, source });
  };
  add(facts.workspace, "workspace");
  for (const p of facts.projects) {
    add(p, "project");
    // «[FS]BE» is named by its tag: «FS» is too short alone, the full name is the term.
    for (const part of p.split(/[\s[\]()]+/)) add(part, "project");
  }
  for (const url of facts.remotes) {
    const parts = remoteParts(url);
    if (!parts) continue;
    add(parts.owner, "remote");
    add(parts.repo, "remote");
  }
  for (const f of facts.folders) add(f, "folder");
  for (const n of facts.manifests) {
    const scoped = /^@([^/]+)\/(.+)$/.exec(n);
    if (scoped) {
      add(scoped[1], "manifest");
      add(scoped[2], "manifest");
    } else add(n.split("/").pop(), "manifest");
  }
  for (const h of facts.hosts) {
    if (isPublicHost(h)) continue;
    add(h, "host");
    const labels = h.split(".");
    if (labels.length >= 2) add(labels[labels.length - 2], "host");
  }
  for (const m of facts.members) {
    add(m.name, "member");
    add(m.email?.split("@")[0], "member");
  }
  return [...out.values()];
}

// The squashed text with, for each squashed character, the index in the original it came from, so
// a match found ignoring separators maps back to a line and its heading.
function squashWithMap(text: string): { flat: string; at: number[] } {
  let flat = "";
  const at: number[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]/gu)) {
    const ch = m[0].toLowerCase();
    flat += ch;
    for (let i = 0; i < ch.length; i++) at.push(m.index!);
  }
  return { flat, at };
}

/** The heading each character falls under, as an array of [start offset, heading] in order. */
function headingsOf(text: string): { at: number; heading: string }[] {
  const out: { at: number; heading: string }[] = [];
  let offset = 0;
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? undefined : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (h) out.push({ at: offset, heading: h });
    offset += line.length + 1;
  }
  return out;
}

// A squashed match counts only where it starts and ends on a word boundary of the squashed text's
// source: `acme` must not hit inside `acmeology`, nor `tik` inside `tiktok`.
function isWordAt(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1]! : "";
  const after = end < text.length ? text[end]! : "";
  const word = /[\p{L}\p{N}]/u;
  return !word.test(before) && !word.test(after);
}

/**
 * Every identifying word in `text` (decision 5): case and separators ignored, whole words only. A
 * place a longer word already covers counts for that word alone: `api.acme-shop.io` is one hit, not
 * also `acme-shop` and `acme` inside it.
 */
export function findLeaks(text: string, terms: readonly IdentifyingTerm[]): LeakHit[] {
  const { flat, at } = squashWithMap(text);
  const heads = headingsOf(text);
  const headingAt = (offset: number): string => {
    let h = "";
    for (const x of heads) {
      if (x.at > offset) break;
      h = x.heading;
    }
    return h;
  };
  const places: { term: IdentifyingTerm; start: number; end: number }[] = [];
  for (const t of terms) {
    const key = squash(t.term);
    if (!key) continue;
    for (let i = flat.indexOf(key); i !== -1; i = flat.indexOf(key, i + 1)) {
      const start = at[i]!;
      const end = at[i + key.length - 1]! + 1;
      if (isWordAt(text, start, end)) places.push({ term: t, start, end });
    }
  }
  const hits = new Map<IdentifyingTerm, LeakHit>();
  for (const p of places) {
    const covered = places.some((o) => o !== p && o.start <= p.start && o.end >= p.end && o.end - o.start > p.end - p.start);
    if (covered) continue;
    const hit = hits.get(p.term) ?? { term: p.term.term, source: p.term.source, count: 0, headings: [] };
    hit.count++;
    const h = headingAt(p.start);
    if (!hit.headings.includes(h)) hit.headings.push(h);
    hits.set(p.term, hit);
  }
  return [...hits.values()].sort((a, b) => b.count - a.count || a.term.localeCompare(b.term));
}

// ── The model review (decision 6) ───────────────────────────────────────────

/** One fragment the reviewer says identifies the source: a verbatim quote and why. */
export type ReviewNote = { quote: string; why: string };

export function portGuideReviewPrompt(guide: string, terms: readonly IdentifyingTerm[]): string {
  return [
    "You review a guide before it is handed to a developer of ANOTHER company. The guide explains how to build a feature that already exists in the author's project; it must not let the reader recognise that project, its client, its product or its people.",
    "",
    "Names known to belong to the author's workspace (already checked separately, do not repeat them):",
    terms.length ? terms.map((t) => `- ${t.term}`).join("\n") : "- none",
    "",
    "List every OTHER fragment of the guide that would let a reader recognise the source: a client, company, brand or product name; a person's name; a domain or URL of the source; a business term or rule specific to one company's domain; a unique number, price, ID or place. Technologies, libraries, public services, general patterns and generic example names (`orders`, `users`, `/api/items`) are fine and must not be listed.",
    "",
    'Answer with JSON only, no prose and no code fence: {"notes":[{"quote":"<verbatim fragment, at most 80 characters, copied exactly from the guide>","why":"<one short sentence>"}]}. Answer {"notes":[]} when nothing identifies the source.',
    "",
    "The guide:",
    "<<<GUIDE",
    guide,
    "GUIDE>>>",
  ].join("\n");
}

/** The reviewer's notes, keeping only quotes that are really in the guide (decision 6). */
export function parsePortGuideReview(answer: string, guide: string): ReviewNote[] {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("the review did not answer with JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.slice(start, end + 1));
  } catch {
    throw new Error("the review did not answer with JSON");
  }
  const notes = parsed && typeof parsed === "object" && "notes" in parsed ? parsed.notes : undefined;
  if (!Array.isArray(notes)) throw new Error("the review did not answer with JSON");
  const out: ReviewNote[] = [];
  const field = (n: unknown, key: "quote" | "why"): string => {
    const v: unknown = n && typeof n === "object" ? Reflect.get(n, key) : undefined;
    return typeof v === "string" ? v.trim() : "";
  };
  for (const n of notes) {
    const quote = field(n, "quote");
    const why = field(n, "why");
    if (!quote || !guide.includes(quote) || out.some((o) => o.quote === quote)) continue;
    out.push({ quote, why });
  }
  return out;
}

// ── The version and its checks ──────────────────────────────────────────────

export type PortGuideReview =
  | { state: "running" }
  | { state: "done"; notes: ReviewNote[] }
  | { state: "failed"; error: string };

/** One version of a session's guide with its checks (decisions 4–7). */
export type PortGuideVersion = {
  version: number;
  title: string;
  markdown: string;
  createdAt: string;
  hits: LeakHit[];
  review: PortGuideReview;
};

/** How many open matches a version has: word hits plus the reviewer's notes. */
export function portGuideOpenCount(v: Pick<PortGuideVersion, "hits" | "review">): number {
  return v.hits.length + (v.review.state === "done" ? v.review.notes.length : 0);
}

// «Попросити прибрати» (decision 7): what the button sends the agent, listing what the checks found.
export function portGuideFixAsk(v: Pick<PortGuideVersion, "version" | "hits" | "review">): string {
  const lines = [`Kermanych's check of guide version ${v.version} found fragments that identify this workspace. Remove or generalise each of them, then hand the whole new version over with \`${PORT_GUIDE_TOOL}\`.`];
  if (v.hits.length) {
    lines.push("", "Names of this workspace:");
    for (const h of v.hits) lines.push(`- «${h.term}» ×${h.count}${h.headings.filter(Boolean).length ? ` (under: ${h.headings.filter(Boolean).join("; ")})` : ""}`);
  }
  if (v.review.state === "done" && v.review.notes.length) {
    lines.push("", "The reviewer's notes:");
    for (const n of v.review.notes) lines.push(`- «${n.quote}» — ${n.why}`);
  }
  return lines.join("\n");
}
