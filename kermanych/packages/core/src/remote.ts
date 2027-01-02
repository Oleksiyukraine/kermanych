// «Пульт» (docs/specs/2026-11-24-mobile-remote-control.md): the operator's phone watches and steers
// this computer's agents through the operator's Tailscale tailnet.
//
// This module is what three parties agree on: the api (apps/api/src/remote), the desktop ui's
// «Налаштування → Пульт» section and bottom-bar mark (apps/ui), and the phone client
// (apps/remote). Pure: no clock, no storage, no Tailscale shapes.

import type { RpcExtensionUIRequest, RpcExtensionUIResponse, Session, SessionStatus, ToolDetail, ToolStat, TranscriptEntry } from "./types";
import type { ApiErrorCode, ApiErrorParams, Locale } from "./i18n-codes";
import { awaitsReply, turnFailed, waitingDelegations } from "./status";

// ── Knobs ───────────────────────────────────────────────────────────────────

/** A one-time pairing code lives this long (spec → Pairing and devices). */
export const REMOTE_PAIRING_TTL_MS = 10 * 60_000;
/** A device key unused this long is refused and its row removed (decision 5). */
export const REMOTE_DEVICE_IDLE_MS = 30 * 24 * 60 * 60_000;
/** Wrong codes allowed against one pairing before it is withdrawn. */
export const REMOTE_PAIRING_ATTEMPTS = 5;
/** The tailnet HTTPS port tried first for `tailscale serve`; the next free one is kept for good. */
export const REMOTE_HTTPS_PORT_DEFAULT = 8443;
/** The operator is «at the computer» while the system was used within this window (decision 4). */
export const REMOTE_PRESENCE_IDLE_S = 120;
/** The phone's key travels in this header (and as `auth.key` on the socket). */
export const REMOTE_KEY_HEADER = "x-kermanych-device-key";
/** The phone client's socket.io path on the remote server. */
export const REMOTE_SOCKET_PATH = "/remote/socket";
/** Every phone route lives under this prefix on the remote server. */
export const REMOTE_API_PREFIX = "/remote/api";

// ── Desktop side (main api, bearer-guarded) ─────────────────────────────────

/** What the api found out about Tailscale on this computer. */
export type RemoteTailscale = {
  /** A `tailscale` CLI was found. */
  installed: boolean;
  /** tailscaled runs and this computer is signed in to a tailnet (`BackendState === "Running"`). */
  running: boolean;
  /** MagicDNS gives this computer a `<host>.<tailnet>.ts.net` name and HTTPS certificates are on. */
  https: boolean;
  /** Linux only: this user may change Tailscale's serve config (`tailscale set --operator`). Always true elsewhere. */
  operator: boolean;
  /** `<host>.<tailnet>.ts.net`, without the trailing dot. */
  dnsName?: string;
  /** The tailnet login this computer is signed in as; the phone must come from the same login. */
  login?: string;
};

/** One paired phone, as the desktop lists it. */
export type RemoteDevice = {
  id: string;
  /** Derived from the phone's browser at pairing, e.g. «iPhone · Safari». */
  name: string;
  createdAt: string;
  lastSeenAt: string;
  /** The phone accepted push notifications. */
  push: boolean;
};

/**
 * off       — «Пульт» is off.
 * blocked   — on, but a Tailscale prerequisite is missing (see `tailscale`); nothing is served.
 * starting  — on, `tailscale serve` is being set up.
 * on        — reachable at `url`.
 * error     — on, setting up failed (`error` says why); the operator may retry with recheck.
 */
export type RemotePhase = "off" | "blocked" | "starting" | "on" | "error";

export type RemoteState = {
  enabled: boolean;
  phase: RemotePhase;
  /** `https://<dnsName>:<port>` while `phase === "on"`. */
  url?: string;
  tailscale: RemoteTailscale;
  devices: RemoteDevice[];
  /** Why serve failed or is blocked: the api's Ukrainian prose, the fallback for `errorCode`. */
  error?: string;
  /** `error`'s stable code (an `errors.*` message in the UI); absent for the CLI's own output. */
  errorCode?: ApiErrorCode;
  errorParams?: ApiErrorParams;
  /** `process.platform` of the computer, so the section can word the Linux operator step. */
  platform: string;
  /** Linux: whether `pkexec` exists, so the section offers the dialog or the `sudo` command. */
  pkexec: boolean;
};

/**
 * POST /remote/hint (docs/specs/2026-12-14-remote-ai-hint.md): the checks again, then the AI's short
 * explanation of what stands in the way and what to do, in the UI's language.
 */
export type RemoteHintRequest = { locale: Locale };
/** `state` after the recheck the hint ran first; `text` is markdown. */
export type RemoteHint = { state: RemoteState; text: string };

/** «Підключити телефон»: what the desktop shows. */
export type RemotePairing = {
  /** `<url>/#pair=<code>` — what the QR encodes. */
  link: string;
  /** Six digits, for typing into the installed web app (iOS keeps its storage apart from Safari). */
  short: string;
  expiresAt: string;
  /** The QR of `link`, as an SVG document. */
  qrSvg: string;
};

// ── Phone side (remote server, device key) ──────────────────────────────────

/** A session as the phone sees it: no paths, no env, no git. */
export type RemoteSession = {
  id: string;
  projectId: string;
  name: string;
  status: SessionStatus;
  /** Runs in its own terminal: answered only on the computer; a message only when idle (decision 8). */
  native: boolean;
  kind: Session["kind"];
  lastActivityAt: string;
  currentTool?: string;
  error?: string;
  /** The open question, for a non-native session waiting for the operator. */
  pendingUiRequest?: RpcExtensionUIRequest;
  /** The agent of a session the operator drives ended its turn; the next move is theirs (`awaitsOperator`). */
  awaitsOperator?: true;
  /** …and that turn ended on a question or a request to them (status.ts `awaitsReply`). */
  awaitingReply?: true;
  /** `stopped` by an error of the model's provider, not by the operator (status.ts `turnFailed`). */
  turnFailed?: true;
  /** The running turn has been silent for long (`Session.stalled`): it may be stuck. */
  stalled?: true;
  /** Tasks its agent proposed that wait for the operator's decision (status.ts `waitingDelegations`); absent when none. */
  waitingDelegations?: number;
};

export type RemoteProject = { id: string; name: string; color?: string };

export type RemotePairRequest = { code: string; name: string };
export type RemotePairResponse = { key: string; deviceId: string };
export type RemoteMe = { deviceId: string; name: string; host: string; vapidPublicKey: string };
export type RemoteList = { projects: RemoteProject[]; sessions: RemoteSession[] };
export type RemoteMessageRequest = { text: string; images?: { data: string; mimeType: string }[] };
export type RemoteAnswerRequest = { res: RpcExtensionUIResponse };
/** `PushSubscription.toJSON()` of the phone's service worker. */
export type RemotePushSubscription = { endpoint: string; expirationTime?: number | null; keys: { p256dh: string; auth: string } };

/**
 * A refusal from the remote server, always JSON `{ code, message }`.
 * unauthorized  — no key, an unknown key, or a lapsed one: pair again.
 * signed_out    — nobody is signed in to Kermanych on the computer.
 * foreign_login — the request came from another tailnet login than the computer's.
 * pairing       — the pairing code is wrong, used or expired.
 * native_busy / native_unsupported — the computer's own refusals, passed through.
 *
 * `message` is the api's Ukrainian prose, for logs only: the phone words every refusal itself, in
 * its own language, from `reason` (when it knows it) or else from `code`. `reason` is a
 * `RemoteFailureReason` for the remote server's own `bad_request`s, or the `ApiErrorCode` of a
 * supervisor refusal relayed as `failed`; `params` are its interpolation values.
 */
export type RemoteErrorCode = "unauthorized" | "signed_out" | "foreign_login" | "pairing" | "not_found" | "bad_request" | "native_busy" | "native_unsupported" | "failed";
export type RemoteFailureReason =
  | "pair_code_missing" // POST /pair without a code
  | "message_not_text" // a message whose `text` is not a string
  | "message_empty" // no text and no photos
  | "message_command" // a leading `/`: commands are the computer's
  | "images_too_many" // more photos than one message takes (params: { max })
  | "image_invalid" // a photo that is not base64 data of an image/* type
  | "answer_invalid" // an answer of no known shape
  | "question_closed" // the answer names a question the agent no longer asks
  | "push_invalid" // a push subscription of no known shape
  | "body_too_large" // the body is over the server's limit
  | "body_not_json"; // the body is not JSON
export type RemoteError = { code: RemoteErrorCode; message: string; reason?: RemoteFailureReason | ApiErrorCode; params?: ApiErrorParams };

/** What the phone's socket receives on its `event` channel. */
export type RemoteEvent =
  | ({ type: "list" } & RemoteList)
  | { type: "session"; session: RemoteSession }
  | { type: "session_removed"; sessionId: string }
  | { type: "transcript_append"; sessionId: string; entry: TranscriptEntry }
  | { type: "transcript_reset"; sessionId: string; entries: TranscriptEntry[] }
  | { type: "transcript_update"; sessionId: string; id: string; status: "ok" | "error"; target?: string; stat?: ToolStat; count?: number; ms?: number; detail?: ToolDetail };

/**
 * What a push notification carries (decision: no conversation text). `input` — a question, through
 * an ask tool or in plain text; `turn` — the agent ended its turn with a result; `error` — a failure;
 * `merged` — the session's pull request was merged; `stalled` — the running turn has been silent for
 * STALL_NOTIFY_MS. `unlisted`: the phone's list does not hold the session (a «Тестування» run), so
 * a tap opens the list.
 */
export type RemotePush = { sessionId: string; project: string; title: string; kind: "input" | "turn" | "error" | "merged" | "stalled"; unlisted?: true };

// ── Rules ───────────────────────────────────────────────────────────────────

/** The phone's view of a session. */
export function toRemoteSession(s: Session): RemoteSession {
  const proposed = waitingDelegations(s);
  return {
    id: s.id,
    projectId: s.projectId,
    name: s.name,
    status: s.status,
    native: s.native === true,
    kind: s.kind,
    lastActivityAt: s.lastActivityAt,
    ...(s.currentTool ? { currentTool: s.currentTool } : {}),
    ...(s.error ? { error: s.error } : {}),
    ...(s.pendingUiRequest && !s.native ? { pendingUiRequest: s.pendingUiRequest } : {}),
    ...(awaitsOperator(s) ? { awaitsOperator: true as const } : {}),
    ...(awaitsReply(s) ? { awaitingReply: true as const } : {}),
    ...(turnFailed(s) ? { turnFailed: true as const } : {}),
    ...(s.stalled ? { stalled: true as const } : {}),
    ...(proposed ? { waitingDelegations: proposed } : {}),
  };
}

/**
 * The agent ended its turn and the next move is the operator's: an answer (`awaitsReply`) or a
 * look at the result. Not for the runs nobody drives — «Посіпака», «Розклад», «Тестувальник» —
 * nor for a turn «Петля після ПР» started, nor for one Kermanych follows with the branch's check.
 */
export function awaitsOperator(s: Session): boolean {
  if (s.status !== "done" && s.status !== "in_review") return false;
  // Set only after a turn of the operator's own, a scheduled session they went on with included.
  if (awaitsReply(s)) return true;
  return !s.minion && !s.schedule && !s.tester && !s.loopTurn && !s.prPending;
}

/**
 * Which push a status transition earns, if any (decision 4): into `waiting_input`, into
 * `error`/`conflict`, or a turn that settled while the agent worked (`thinking`/`tool`): on an error
 * of the model's provider (`turnFailed`), or in a state that awaits the operator — `input` too when
 * it ended on a question to them. A fork set idle or a PR noticed on a settled session is no turn.
 * And, with no change of status, a running turn the watchdog has just marked as stalled.
 */
export function remotePushKind(before: Pick<Session, "status" | "stalled"> | undefined, next: Session): RemotePush["kind"] | undefined {
  if (next.stalled && !before?.stalled) return "stalled";
  const prev = before?.status;
  const status = next.status;
  if (prev === status) return undefined;
  if (status === "waiting_input") return "input";
  if ((status === "error" || status === "conflict") && prev !== "error" && prev !== "conflict") return "error";
  if (prev !== "thinking" && prev !== "tool") return undefined;
  if (turnFailed(next)) return "error";
  if (awaitsOperator(next)) return awaitsReply(next) ? "input" : "turn";
  return undefined;
}
