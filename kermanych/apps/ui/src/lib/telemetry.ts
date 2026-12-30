// apps/ui/src/lib/telemetry.ts
// Product analytics: how people use Kermanych itself, sent to PostHog
// (docs/specs/2026-12-21-posthog-product-analytics.md; the events are listed in
// docs/analytics/tracking-plan.md). Not to be confused with lib/analytics.ts, which computes the
// «Аналітика» page from the operator's own sessions.
//
// Off unless the build carries VITE_POSTHOG_KEY (the release workflow sets it), so `pnpm dev`,
// a preview and the tests send nothing. On a configured build it is on until the operator turns
// it off in Налаштування → «Загальне» (`telemetryOn`, device-local).
//
// What never leaves the machine: names, emails, GitHub handles, task or message texts, file
// paths, branch names, URLs. A person is the Supabase user id; screens are route names; failed
// requests are path templates; toast texts are scrubbed (`scrub`). Autocapture keeps the click
// but masks element text and attributes; there is no session recording.
import posthog, { type CaptureResult, type Properties } from 'posthog-js/full/no-external';
import type { Session } from '@kermanych/core';
import { persisted } from './persisted';
import { IS_PREVIEW } from './preview';

const KEY = import.meta.env.VITE_POSTHOG_KEY ?? '';
// US Cloud (decision 1); VITE_POSTHOG_HOST points a test build at another project or a proxy.
const HOST = import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com';

/** True when this build can send anything at all. */
export const TELEMETRY_CONFIGURED = KEY !== '' && !IS_PREVIEW;

/** The operator's switch. Device-local, like every other screen preference. */
export const telemetryOn = persisted(
  'kermanych.telemetry',
  true,
  (raw) => raw !== '0',
  (on) => (on ? '1' : '0'),
);

// The plan's events (docs/analytics/tracking-plan.md → «Події»). A name outside this list is a
// type error, so the plan and the code cannot drift silently.
export type TelemetryEvent =
  | 'sign_in_started'
  | 'sign_in_failed'
  | 'sign_in_completed'
  | 'signed_out'
  | 'session_expired'
  | 'ai_provider_chosen'
  | 'runtime_check_failed'
  | 'welcome_screen_viewed'
  | 'welcome_action_clicked'
  | 'workspace_created'
  | 'project_wizard_opened'
  | 'project_wizard_step_viewed'
  | 'project_wizard_failed'
  | 'project_wizard_closed'
  | 'project_created'
  | 'project_connected'
  | 'onboarding_checklist_opened'
  | 'onboarding_card_done'
  | 'onboarding_checklist_dismissed'
  | 'task_created'
  | 'session_started'
  | 'prompt_sent'
  | 'pr_opened'
  | 'session_merged'
  | 'session_failed'
  | 'session_paused_by_limit'
  | 'integration_connected'
  | 'feedback_sent'
  | 'feature_used'
  | 'advice_shown'
  | 'advice_action'
  | 'api_request_failed'
  | 'error_shown';

// `feature_used.feature`: the features whose adoption the team wants to compare. A feature
// with few distinct users here is one people do not find.
export type Feature =
  | 'voice_conversation'
  | 'voice_dictation'
  | 'session_browser'
  | 'live_preview'
  | 'device_preview'
  | 'terminal'
  | 'remote_control'
  | 'mcp_server_added'
  | 'skill_saved'
  | 'skill_imported'
  | 'finding_dismissed'
  | 'finding_filed'
  | 'findings_triage_started'
  | 'findings_triage_confirmed'
  | 'qa_run'
  | 'testing_run'
  | 'testing_exploration'
  | 'central_terminal'
  | 'cuk_message'
  | 'schedule_run_now'
  | 'management_assistant_message'
  | 'screen_capture'
  | 'decision_form_answered'
  | 'break_game';

type Context = { appVersion: string; client: 'desktop' | 'web'; uiLanguage: string };

let started = false;
let context: Context | undefined;
// The local counter of «Поради» (docs/specs/2026-12-25-cuk-setup-and-feature-advice.md, decision 8).
let countLocally: ((feature: Feature | 'prompt_sent') => void) | undefined;
// The signed-in person, kept while telemetry is off so turning it on later identifies them.
let person: { id: string; props: Properties } | undefined;
let identifiedId: string | undefined;
// The current screen as a path of route names only (`/settings/app-general`), for every event's URL.
let screenPath = '/';

/** Called once, from boot/telemetry.ts. Starts PostHog when the build and the operator allow it. */
export function initTelemetry(ctx: Context): void {
  context = ctx;
  if (telemetryOn.value) start();
}

/**
 * Who counts a used feature on this machine (boot/telemetry.ts). Not analytics: it hears every use,
 * whatever the switch and the build's key say, and nothing of it leaves the machine.
 */
export function onFeatureUse(count: (feature: Feature | 'prompt_sent') => void): void {
  countLocally = count;
}

/** Applies the switch in Налаштування. */
export function setTelemetryEnabled(on: boolean): void {
  telemetryOn.value = on;
  if (!TELEMETRY_CONFIGURED) return;
  if (!on) {
    if (started) posthog.opt_out_capturing();
    return;
  }
  if (started) posthog.opt_in_capturing({ captureEventName: null });
  else start();
}

function start(): void {
  if (started || !TELEMETRY_CONFIGURED || !context) return;
  started = true;
  posthog.init(KEY, {
    api_host: HOST,
    defaults: '2026-08-30',
    // file:// (the desktop app) keeps no cookies; localStorage works in both builds.
    persistence: 'localStorage',
    person_profiles: 'identified_only',
    // Screens are captured by hand from the router (trackScreen): a hash URL carries ids.
    capture_pageview: false,
    capture_pageleave: false,
    autocapture: true,
    rageclick: true,
    capture_dead_clicks: true,
    mask_all_text: true,
    mask_all_element_attributes: true,
    capture_exceptions: true,
    disable_session_recording: true,
    disable_surveys: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    save_referrer: false,
    before_send: sanitizeEvent,
  });
  // A previous «off» left PostHog's own opt-out stored; the switch is the one source of truth.
  if (posthog.has_opted_out_capturing()) posthog.opt_in_capturing({ captureEventName: null });
  // `build`: a `quasar dev` run with a key in apps/ui/.env reports the same app_version and
  // client as the release, so the plan's baseline counts `build = release` only.
  posthog.register({
    app_version: context.appVersion,
    client: context.client,
    ui_language: context.uiLanguage,
    build: import.meta.env.DEV ? 'dev' : 'release',
  });
  if (person) identify(person.id, person.props);
}

function live(): boolean {
  return started && telemetryOn.value;
}

/** Sends one plan event. A no-op while telemetry is off. */
export function track(event: TelemetryEvent, props: Properties = {}): void {
  if (live()) posthog.capture(event, props);
}

/** `feature_used`: one event for every feature, so adoption is one breakdown by `feature`. Counted locally too. */
export function trackFeature(feature: Feature, props: Properties = {}): void {
  countLocally?.(feature);
  track('feature_used', { ...props, feature });
}

/** The signed-in person: the internal id and technical properties only (decision 4). */
export function identifyUser(id: string, props: Properties = {}): void {
  person = { id, props: { ...person?.props, ...props } };
  if (live()) identify(id, person.props);
}

function identify(id: string, props: Properties): void {
  if (identifiedId === id) {
    posthog.setPersonProperties(props);
    return;
  }
  identifiedId = id;
  posthog.identify(id, props);
}

/** Sign-out: the next person on this machine starts a fresh anonymous id. */
export function forgetUser(): void {
  person = undefined;
  if (!identifiedId) return;
  identifiedId = undefined;
  if (started) posthog.reset();
}

export function setUiLanguage(uiLanguage: string): void {
  if (context) context.uiLanguage = uiLanguage;
  if (started) posthog.register({ ui_language: uiLanguage });
}

/** A route change: `$pageview` named by the route, never by its params' values beyond a section. */
export function trackScreen(name: string, section?: string): void {
  screenPath = section ? `/${name}/${section}` : `/${name}`;
  if (live()) posthog.capture('$pageview', { screen: name, ...(section ? { section } : {}) });
}

/**
 * A modal that is a screen of its own (a project's settings): the same `$pageview`, and errors shown
 * in it name it. Returns what gives the path back to the screen under it, for when it closes.
 */
export function trackModalScreen(name: string, section?: string): () => void {
  const under = screenPath;
  trackScreen(name, section);
  const own = screenPath;
  return () => {
    if (screenPath === own) screenPath = under;
  };
}

// The session flags that say what a session was started for, first match wins.
const ROLE_FLAGS = ['minion', 'tester', 'testRun', 'schedule', 'synergy', 'deepAnalysis', 'marketer', 'investigation', 'findingsTriage'] as const;

// What a session is, in the words the plan's session events share.
function sessionProps(s: Session): Properties {
  return {
    runtime: s.native ? (s.runtime ?? 'native') : 'kermanych',
    kind: s.kind,
    role: ROLE_FLAGS.find((k) => !!s[k]) ?? 'none',
    from_task: !!s.taskId,
    multi_repo: !!s.extraRepos?.length,
  };
}

/**
 * The plan events one `session_update` stands for: `before` is the row the store held, undefined
 * for a session it has not seen. Pure, so the transitions are tested without a socket.
 */
export function sessionEvents(before: Session | undefined, after: Session): [TelemetryEvent, Properties][] {
  const out: [TelemetryEvent, Properties][] = [];
  if (!before) out.push(['session_started', sessionProps(after)]);
  if (!before?.prOpened && after.prOpened) out.push(['pr_opened', sessionProps(after)]);
  if (before?.status !== after.status) {
    if (after.status === 'merged' && before) out.push(['session_merged', sessionProps(after)]);
    if (after.status === 'error') out.push(['session_failed', { ...sessionProps(after), error_code: after.errorCode ?? 'unknown' }]);
    if (after.status === 'paused_limit') out.push(['session_paused_by_limit', sessionProps(after)]);
  }
  return out;
}

/** Sends the events of one session change (stores/orchestrator.ts, after the snapshot). */
export function trackSession(before: Session | undefined, after: Session): void {
  if (!live()) return;
  for (const [event, props] of sessionEvents(before, after)) track(event, props);
}

/** A message sent to an agent session from Kermanych's composer (never its text). Counted locally too. */
export function trackPrompt(s: Session | undefined, props: Properties): void {
  countLocally?.('prompt_sent');
  track('prompt_sent', { ...(s ? sessionProps(s) : {}), ...props });
}

// A failure that repeats (a poll against a dead route, a toast in a loop) is reported once a minute.
const THROTTLE_MS = 60_000;
const lastSent = new Map<string, number>();
function throttled(key: string): boolean {
  const now = Date.now();
  const last = lastSent.get(key);
  if (last !== undefined && now - last < THROTTLE_MS) return true;
  lastSent.set(key, now);
  return false;
}

/** A request to the local api that failed. `status` 0: it never reached the api. */
export function trackApiFailure(method: string, path: string, status: number, code?: string): void {
  if (!live()) return;
  const template = apiPathTemplate(path);
  if (throttled(`api ${method} ${template} ${status} ${code ?? ''}`)) return;
  track('api_request_failed', { method, path: template, status, ...(code ? { error_code: code } : {}) });
}

/** An error toast the operator saw, with the screen it appeared on. */
export function trackErrorShown(message: string): void {
  if (!live()) return;
  const text = scrub(message);
  if (throttled(`toast ${text}`)) return;
  track('error_shown', { message: text, screen: screenPath });
}

/** An exception nobody caught (Vue's errorHandler; window errors PostHog catches itself). */
export function captureError(error: unknown, props: Properties = {}): void {
  if (live()) posthog.captureException(error, props);
}

// ── Scrubbing ───────────────────────────────────────────────────────────────

const UUID_LIKE = /^[0-9a-f]{8,}(?:-[0-9a-f]{4,})*$/i;
// A path segment kept as-is: a lowercase route word (`sessions`, `mcp-servers`). Anything with a
// digit, an upper-case letter, a dot or an escape is a value (an id, a name, a file) → `:id`.
const ROUTE_WORD = /^[a-z]+(?:[-_][a-z]+)*$/;

/** `/sessions/3f9a…/preview?x=1` → `/sessions/:id/preview`. */
export function apiPathTemplate(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? '';
  return bare
    .split('/')
    .map((s) => (s === '' || (ROUTE_WORD.test(s) && !UUID_LIKE.test(s)) ? s : ':id'))
    .join('/');
}

/** Removes what may identify a person or a project from a free text, and caps its length. */
export function scrub(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\S*[/\\]\S*/g, '<path>')
    .replace(/\b[0-9a-f]{8,}(?:-[0-9a-f]{4,})*\b/gi, '<id>')
    .replace(/\d{4,}/g, '<n>')
    .slice(0, 200);
}

const URL_PROPS = ['$current_url', '$initial_current_url'];
const PATH_PROPS = ['$pathname', '$initial_pathname'];
const DROPPED_PROPS = ['$referrer', '$referring_domain', '$initial_referrer', '$initial_referring_domain'];
// macOS and Linux home folders in stack frames: the user name is the folder's.
const HOME = /\/(Users|home)\/[^/"\\]+/g;

function scrubProps(p: Properties | undefined): void {
  if (!p) return;
  for (const k of URL_PROPS) if (k in p) p[k] = `kermanych://app${screenPath}`;
  for (const k of PATH_PROPS) if (k in p) p[k] = screenPath;
  for (const k of DROPPED_PROPS) delete p[k];
}

/** PostHog's `before_send`: every event's URL becomes the screen path; exceptions lose home paths. */
export function sanitizeEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event) return event;
  scrubProps(event.properties);
  scrubProps(event.$set);
  scrubProps(event.$set_once);
  if (event.event === '$exception') {
    event.properties = JSON.parse(JSON.stringify(event.properties).replace(HOME, '/$1/~')) as Properties;
  }
  return event;
}
