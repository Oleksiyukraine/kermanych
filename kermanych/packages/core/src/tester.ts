// «Тестувальник» (docs/specs/2026-11-04-qa-tester-agent.md): the agent that walks a card's QA
// checklist in the live browser — or on a Mobile project's device
// (docs/specs/2026-11-04-tester-mobile-device.md) — and records a verdict per item. This module is the shared
// contract between the api (launch, MCP tools, hand-off), the UI (button scope, badges, settings)
// and the model (the appended contract). The editable instruction lives in agents.ts.

import { platformHasBrowser, platformHasDevice, platformHasPreview, type Platform } from "./platform";
import { QA_VERDICT_STATUSES, type QaAgentVerdict, type QaChecklistItem, type QaVerdictStatus } from "./task-actions";
import type { ThinkingLevel } from "./thinking";

/**
 * What a run starts on when the project's tester settings choose nothing
 * (docs/specs/2026-11-18-faster-tester-runs.md, decision 1): the run walks a known flow in many
 * short turns, so the time is the model's per-turn latency, not its reasoning — Синергія's pair.
 * A model the machine's catalogue lacks falls back to the project's default.
 */
export const TESTER_DEFAULT_MODEL = "claude-sonnet-5-5";
export const TESTER_DEFAULT_EFFORT: ThinkingLevel = "low";

/** The MCP tool that records one item's verdict. */
export const QA_RESULT_TOOL = "report_qa_result";
/** The MCP tool that writes a checklist the tester composed, only onto a card that has none. */
export const QA_CHECKLIST_TOOL = "set_qa_checklist";
/** The MCP tool that types a configured account's login or password without the model seeing it. */
export const CREDENTIAL_TOOL = "browser_type_credential";
/**
 * Its device counterpart for a Mobile project (docs/specs/2026-11-04-tester-mobile-device.md,
 * decision 4): types into the focused field of the doer's device.
 */
export const DEVICE_CREDENTIAL_TOOL = "device_type_credential";

/**
 * Which items a run checks (decision 11): `all`, or `open` — every item without a `passed`
 * verdict (failed, blocked, never tested).
 */
export type QaRunScope = "all" | "open";

export function isQaRunScope(v: unknown): v is QaRunScope {
  return v === "all" || v === "open";
}

export function isQaVerdictStatus(v: unknown): v is QaVerdictStatus {
  return typeof v === "string" && (QA_VERDICT_STATUSES as readonly string[]).includes(v);
}

/** The items a run of `scope` checks, in checklist order. Human ticks never matter. */
export function qaItemsInScope(items: readonly QaChecklistItem[], scope: QaRunScope): QaChecklistItem[] {
  return scope === "all" ? [...items] : items.filter((i) => i.agent?.status !== "passed");
}

/** Whether any item carries a verdict — the point where the button starts offering a scope. */
export function qaHasVerdicts(items: readonly QaChecklistItem[]): boolean {
  return items.some((i) => i.agent !== undefined);
}

/**
 * Why «Виконати тестування» cannot start on a session now (decision 12), or null when it can.
 * One function for the api's guard and the UI's disabled-with-hint button, so they never disagree.
 * `running` is checked before the rest: while a tester runs, the button leads to it.
 */
export type TesterRefusal =
  | "running" // a tester of this session is already running
  | "not-agent" // not a doer session (chat, discussion, review fork)
  | "finished" // merged, or its worktree is gone
  | "no-card" // no taskId: nowhere to store the checklist
  | "busy" // the doer is mid-turn
  | "no-browser" // a project with a browser, and no desktop browser host (web build)
  | "platform" // a back-end project: neither a browser nor a device
  | "no-preview"; // the doer's `.kermanych/preview.json` is missing or invalid

export function testerRefusal(input: {
  kind: string;
  status: string;
  worktree: boolean;
  worktreePath: string;
  taskId?: string;
  runningTester: boolean;
  browserHost: boolean;
  /**
   * The project's platform. A Mobile project is tested on the doer's device, which runs in the
   * api, so it needs no browser host (docs/specs/2026-11-04-tester-mobile-device.md, decision 7).
   */
  platform: Platform | null | undefined;
  /**
   * The doer's preview config (docs/specs/2026-11-04-session-env-and-tester-preview-gate.md,
   * decision 3); undefined while it is not known, which refuses nothing — the api always knows.
   */
  previewConfig?: "ok" | "missing" | "invalid" | undefined;
}): TesterRefusal | null {
  if (input.runningTester) return "running";
  if (input.kind !== "agent") return "not-agent";
  if (input.status === "merged" || (input.worktree && !input.worktreePath)) return "finished";
  if (!input.taskId) return "no-card";
  if (!platformHasPreview(input.platform)) return "platform";
  if (platformHasBrowser(input.platform) && !input.browserHost) return "no-browser";
  if (input.previewConfig === "missing" || input.previewConfig === "invalid") return "no-preview";
  if (input.status === "thinking" || input.status === "tool") return "busy";
  return null;
}

/**
 * The message ⤴ «Передати виконавцю» sends the doer (decision 13): every failed or blocked item
 * this tester session reported, with its note and screenshot. Empty when there is nothing to hand
 * over — every item of the run passed — so the caller retires the child without a message.
 */
export function qaHandoffText(testerName: string, testerSessionId: string, items: readonly QaChecklistItem[]): string {
  const bad = items.filter(
    (i): i is QaChecklistItem & { agent: QaAgentVerdict } =>
      i.agent?.sessionId === testerSessionId && (i.agent.status === "failed" || i.agent.status === "blocked"),
  );
  if (bad.length === 0) return "";
  const lines = bad.map((i) => {
    const mark = i.agent.status === "failed" ? "✗ не пройдено" : "⏸ заблоковано";
    const shot = i.agent.screenshot ? `\n  Скріншот: \`${i.agent.screenshot}\`` : "";
    return `- ${mark} — ${i.text}\n  ${i.agent.note.trim()}${shot}`;
  });
  return [
    `[${testerName}]: ${bad.length} з ${items.length} пунктів QA-чеклиста не пройшли перевірку в браузері.`,
    "",
    ...lines,
    "",
    "Виправ те, що є дефектом цієї зміни; якщо пункт хибний або заблокований не кодом — скажи про це оператору.",
  ].join("\n");
}

// ── settings (machine-local, per project; decision 4) ────────────────────────────

export type TesterAccount = {
  id: string;
  /** The role or label the agent picks the account by: «Адмін», «Звичайний користувач». */
  name: string;
  login: string;
  password: string;
  note: string;
};

export type TesterSettings = {
  /** Optional sign-in path, e.g. `/login`. Empty means «not set». */
  loginPath: string;
  /** Free text for the tester: test data, limits, what never to press. */
  notes: string;
  accounts: TesterAccount[];
  /** The model a run starts on; empty means TESTER_DEFAULT_MODEL (faster-tester-runs, decision 2). */
  model: string;
  /** The effort a run starts on; empty means TESTER_DEFAULT_EFFORT. */
  effort: ThinkingLevel | "";
};

export const EMPTY_TESTER_SETTINGS: TesterSettings = { loginPath: "", notes: "", accounts: [], model: "", effort: "" };

// ── prompt pieces (model-facing, so English) ──────────────────────────────────────

/** The `{{items}}` hole: the in-scope items with their ids, or the ask to compose a checklist first. */
export function testerItemsBlock(items: readonly QaChecklistItem[]): string {
  if (items.length === 0)
    return [
      "The card has no QA checklist yet. Compose one first, following the `qa-tester` skill: the ",
      "user-observable things to verify on this branch's change, derived from the task, its task ",
      `document under \`docs/specs/\` if there is one, and \`git diff\` against the base branch. Save it with \`${QA_CHECKLIST_TOOL}\`, `,
      "which answers with the item ids, then walk every item it returned.",
    ].join("");
  return items.map((i) => `- \`${i.id}\`: ${i.text}`).join("\n");
}

/** The `{{accounts}}` hole: names, logins and notes — never a password (decision 5). */
export function testerAccountsBlock(accounts: readonly Pick<TesterAccount, "name" | "login" | "note">[]): string {
  if (accounts.length === 0)
    return "No test accounts are configured. An item that needs a signed-in user is `blocked` with that reason.";
  return accounts
    .map((a) => `- «${a.name}» — login \`${a.login}\`${a.note.trim() ? ` — ${a.note.trim()}` : ""}`)
    .join("\n");
}

// A deep link such as `myapp://login`: what «Сторінка входу» holds in a Mobile project.
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The `{{loginPath}}` hole. In a Mobile project only a deep link means anything; a path such as
 * `/login` is ignored there (docs/specs/2026-11-04-tester-mobile-device.md, decision 5).
 */
export function testerLoginPathLine(loginPath: string, platform: Platform | null | undefined): string {
  const value = loginPath.trim();
  if (!platformHasDevice(platform)) return value || "not set — find the sign-in page yourself";
  return URL_SCHEME.test(value) ? `\`${value}\` — open it with \`device_open_url\`` : "not set — find the sign-in screen in the app yourself";
}

export function testerNotesBlock(notes: string): string {
  return notes.trim() || "None.";
}

/**
 * The system-prompt section of an operator's session — an agent, a «Посіпака» run, a research
 * chat — that can reach the live preview through `surface`
 * (docs/specs/2026-12-07-test-accounts-for-session-agent.md): the project's test accounts by
 * name, login and note, never a password, and the credential tool that types one. The browser
 * keeps one sign-in per project, shared with the operator, so the session must never sign out of
 * a sign-in it did not make. With no accounts it says where the operator adds them.
 */
export function sessionAccountsAppend(settings: Pick<TesterSettings, "loginPath" | "accounts">, surface: "browser" | "device"): string {
  const device = surface === "device";
  const head = "## Test accounts (this project)\n\n";
  const where = "«Тестування» → «⚙ Налаштування тестування»";
  if (settings.accounts.length === 0)
    return [
      head,
      `No test accounts are configured for this project, so you cannot sign in to the live preview yourself. When a check `,
      `needs a signed-in user, say so in your reply: the operator can ${device ? "sign in on the device" : "sign in with «Увійти як» in the session browser"}, `,
      `or add test accounts in ${where} — a session started after that signs in by itself.`,
    ].join("");
  const tool = device ? DEVICE_CREDENTIAL_TOOL : CREDENTIAL_TOOL;
  const page = device ? "screen" : "page";
  return [
    head,
    `When the live preview asks for a sign-in, sign in yourself with one of these accounts (from ${where} on this machine): `,
    "do not stop to ask the operator to sign in, and do not skip a check in the preview because of a sign-in. You see ",
    `names, logins and notes, never a password: type the login and the password with \`${tool}\`${device ? " (tap the field first)" : ""} — name `,
    `the account and the field, and Kermanych types the value — and never read a password back from the ${page}.\n\n`,
    `${testerAccountsBlock(settings.accounts)}\n\n`,
    `Sign-in ${page}: ${testerLoginPathLine(settings.loginPath, device ? "mobile" : "web")}\n\n`,
    device
      ? "A sign-in the app on the device already holds may be the operator's. "
      : "The session browser keeps one sign-in per project, shared with the operator and the project's other sessions. ",
    "A preview that is already signed in stays so: work as that user, and never sign out of a sign-in you did not make ",
    "in this session, nor change any account's password, e-mail or roles. When the signed-in user cannot do what the check ",
    "needs, say so instead of signing out.",
  ].join("");
}

/** Where a run's screenshots go: `docs/qa/<YYYY-MM-DD>-<branch tail>`. */
export function qaScreenshotDir(date: Date, branch: string): string {
  const day = date.toISOString().slice(0, 10);
  const tail = (branch.split("/").pop() || "session").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "session";
  return `docs/qa/${day}-${tail}`;
}

/**
 * Appended after the tester's rendered instruction — the default or any override — the way the
 * minion gets MINION_OUTCOME_CONTRACT, so no rewrite can drop how a run works and reports. The
 * surface it names is the platform's: the browser, or a Mobile project's device
 * (docs/specs/2026-11-04-tester-mobile-device.md, decisions 1 and 7).
 */
export function testerContract(screenshotDir: string, platform: Platform | null | undefined): string {
  const device = platformHasDevice(platform);
  const surface = device
    ? [
        "- This is a Mobile project: you test the app on the session's device. Your first call is `preview_start`: it ",
        "restarts this branch's live preview with the app's data cleared, so the app starts signed out with empty ",
        "storage. The device tools are refused until it has run. Then drive the app with the `device_*` tools. Where ",
        "the instruction above says browser or page, read device or screen.\n",
      ]
    : [
        "- Work in this branch's live preview: `preview_status`, `preview_start` when it is not running, then ",
        "`browser_navigate` with no URL to open it. Your browser starts empty and signed out on every run. The ",
        "page's console and network requests count as what you observed.\n",
      ];
  const where = device ? "on the device" : "in the browser";
  const pre = device ? "device" : "browser";
  const shot = `${pre}_screenshot`;
  const credential = device ? DEVICE_CREDENTIAL_TOOL : CREDENTIAL_TOOL;
  const action = device ? "device_tap" : "browser_click";
  return [
    "How this run works and reports — this step is Kermanych's own and applies whatever the instruction above says:\n",
    ...surface,
    `- For every checklist item, in order: perform it ${where}, then call \`${QA_RESULT_TOOL}\` exactly once `,
    `with its \`itemId\`, a \`status\` and a \`note\`. \`passed\` — the app did what the item says. \`failed\` — it did not: `,
    "the note says what you did, what you expected and what you saw. `blocked` — you could not perform the item ",
    "(no account with the needed role, a sign-in you cannot pass, the preview does not start, missing data): ",
    "the note says what stopped you. Never report a result you did not observe.\n",
    `- For every \`failed\` item, save a screenshot with \`${shot}\` and \`path\` set to \`${screenshotDir}/<itemId>.png\`, `,
    `and pass that path as \`screenshot\` to \`${QA_RESULT_TOOL}\`.\n`,
    // Fewer round trips (docs/specs/2026-11-18-faster-tester-runs.md, decision 3): a run's time is
    // its number of model turns, and a quarter of them only looked at the result of the previous one.
    "- Be quick: the checklist already says what to check, so this is a walk through a known flow, not an ",
    "investigation. Open code or docs only when an item does not tell you where to go, and do not repeat a check ",
    "you have already observed.\n",
    "- Put calls that follow each other into one response — they run one after another, in order: an action ",
    `together with the check of its result (\`${action}\` then \`${pre}_wait_for\` or \`${pre}_snapshot\`), and an `,
    `item's \`${QA_RESULT_TOOL}\` together with the first action of the next item. Make a separate step only when `,
    "the next call depends on what you are about to see.\n",
    `- Read the ${device ? "screen" : "page"} with \`${pre}_snapshot\` and \`${pre}_wait_for\`; take a screenshot only to `,
    "judge something visual (layout, colour, an image) or for a failed item.\n",
    `- Type logins and passwords only with \`${credential}\`; you are never given a password and must not `,
    `read one back from the ${device ? "screen" : "page"}.\n`,
    "- Write the notes in the language you were told to communicate in.\n",
    "- Do not edit, create or delete any file other than those screenshots, and do not commit.\n",
    "- When every item has a verdict, end your turn with one short paragraph: how many items passed, failed and ",
    "were blocked, and the most important failure.",
  ].join("");
}
