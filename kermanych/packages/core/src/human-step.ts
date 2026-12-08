// «Крок для людини» (docs/specs/2026-12-07-human-step.md): a command the agent cannot or must not
// run itself, handed to the operator. A managed session's agent gets `hand_to_operator` as an omp
// host tool; the api turns its call into a `pendingUiRequest` with `method: "human_step"`, runs
// the command in its own pty when the operator says so, and answers the call with the command's
// exit code and the tail of its screen. Pure: the api, the ui and the voice bridge read the same
// rules from here.
import type { HumanStep, HumanStepPlace, RpcExtensionUIRequest } from "./types";

export const HAND_TO_OPERATOR_TOOL = "hand_to_operator";
// The method of the `pendingUiRequest` the api builds from a `hand_to_operator` call. Never sent
// by omp, like «Анкета рішень»'s `questionnaire`.
export const HUMAN_STEP_METHOD = "human_step";

// What of the screen goes back to the agent (decision 4): its last lines, and no more bytes than
// this — a `cat` of a big file must not flood the agent's context.
export const HUMAN_STEP_TAIL_LINES = 200;
export const HUMAN_STEP_TAIL_BYTES = 16 * 1024;

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/**
 * The step of a `hand_to_operator` call, or the reason it cannot be shown. The directory is only
 * checked for shape here; whether it lies under the session's roots is the api's call
 * (`humanStepPlace`), because only the api knows the roots.
 */
export function readHumanStep(args: unknown): { step: Omit<HumanStep, "place"> } | { error: string } {
  const r = (args ?? {}) as Partial<Record<keyof HumanStep, unknown>>;
  if (!nonEmpty(r.command)) return { error: "`command` must be a non-empty string." };
  if (!nonEmpty(r.cwd) || !r.cwd.trim().startsWith("/")) return { error: "`cwd` must be an absolute path." };
  if (r.cwd.split("/").includes("..")) return { error: "`cwd` must not contain `..`." };
  if (!nonEmpty(r.purpose)) return { error: "`purpose` must say, in a sentence, why the operator should run the command." };
  if (r.expected !== undefined && typeof r.expected !== "string") return { error: "`expected` must be a string when given." };
  const expected = typeof r.expected === "string" ? r.expected.trim() : "";
  return {
    step: {
      command: r.command.trim(),
      cwd: trimSlash(r.cwd.trim()),
      purpose: r.purpose.trim(),
      ...(expected ? { expected } : {}),
    },
  };
}

function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * Which of the session's roots `cwd` lies in (decision 5): the deepest one wins, because a
 * worktree usually sits inside its project's checkout (`.worktrees/…`). Undefined: outside them
 * all. Paths are compared as given; the api resolves symlinks first.
 */
export function humanStepPlace(cwd: string, roots: readonly { path: string; place: HumanStepPlace }[]): HumanStepPlace | undefined {
  const dir = trimSlash(cwd);
  let best: { path: string; place: HumanStepPlace } | undefined;
  for (const root of roots) {
    const path = trimSlash(root.path);
    if (!path) continue;
    if (dir !== path && !dir.startsWith(path === "/" ? "/" : `${path}/`)) continue;
    if (!best || path.length > best.path.length) best = { path, place: root.place };
  }
  return best?.place;
}

// CSI / OSC / other ESC sequences and the C0 controls a screen's plain text should not carry.
// The tail is read from the headless screen as text, so these are only what a program printed
// that xterm kept verbatim; stripped anyway, the agent reads plain lines.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x1f\x7f]/g;

/**
 * The screen's lines as the agent gets them: ANSI and controls stripped, trailing blank lines
 * dropped, the last HUMAN_STEP_TAIL_LINES kept, then cut from the front to HUMAN_STEP_TAIL_BYTES.
 * `cut`: lines were dropped from the front.
 */
export function humanStepTail(lines: readonly string[]): { text: string; cut: boolean } {
  const clean = lines.map((l) => l.replace(ANSI, "").replace(/\s+$/, ""));
  while (clean.length && !clean.at(-1)) clean.pop();
  while (clean.length && !clean[0]) clean.shift();
  let cut = clean.length > HUMAN_STEP_TAIL_LINES;
  let text = clean.slice(-HUMAN_STEP_TAIL_LINES).join("\n");
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > HUMAN_STEP_TAIL_BYTES) {
    cut = true;
    text = new TextDecoder().decode(bytes.slice(bytes.length - HUMAN_STEP_TAIL_BYTES)).replace(/^\uFFFD+/, "");
    const nl = text.indexOf("\n");
    if (nl >= 0) text = text.slice(nl + 1);
  }
  return { text, cut };
}

export type HumanStepEnd = { exitCode: number; signal?: number; tail: { text: string; cut: boolean } };

/**
 * The exit code as a shell reports it: a command killed by a signal exits 128 + its number (Ctrl+C
 * is 130). node-pty reports zsh's `exec`ed command as exit 0 with the signal, sh's as 130 with none.
 */
export function humanStepExitCode(end: { exitCode: number; signal?: number }): number {
  return end.signal ? 128 + end.signal : end.exitCode;
}

/** The tool result the agent reads once the command ended (decision 4). */
export function humanStepResultText(step: HumanStep, ran: string, end: HumanStepEnd): string {
  const lines = [`The operator ran the step in Kermanych's terminal, in ${step.cwd} (${step.place === "checkout" ? "the project's main checkout" : "the session's worktree"}).`];
  if (ran === step.command) lines.push("Command:", ran);
  else lines.push("Command, edited by the operator before running it:", ran, "", "You had handed over:", step.command);
  lines.push("");
  const code = humanStepExitCode(end);
  if (!end.signal) lines.push(`Exit code: ${code}.`);
  else lines.push(`Exit code: ${code} — ended by signal ${end.signal}${end.signal === 2 ? " (SIGINT: the operator pressed Ctrl+C)" : ""}.`);
  if (!end.tail.text) lines.push("It printed nothing.");
  else lines.push(end.tail.cut ? "The end of its output (earlier lines cut):" : "Its output:", end.tail.text);
  return lines.join("\n");
}

/** The tool result when the operator wrote a message instead of running the command (decision 7). */
export function humanStepMessageResultText(message: string): string {
  return [
    "The operator did not run the command and wrote this message instead:",
    "",
    message,
    "",
    "Answer the message; hand the step over again if it is still needed.",
  ].join("\n");
}

/** Whether a pending request is Kermanych's «Крок для людини». */
export function isHumanStep(req: RpcExtensionUIRequest | undefined): req is RpcExtensionUIRequest & { step: HumanStep } {
  return req?.method === HUMAN_STEP_METHOD && !!req.step && typeof req.step.command === "string";
}
