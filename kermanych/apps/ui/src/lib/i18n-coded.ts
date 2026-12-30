// apps/ui/src/lib/i18n-coded.ts
// The one place the UI turns a server-produced `code`+`params` into localized prose. The
// server always sends its Ukrainian `text`/`message` too, so a code this build has no
// translation for degrades to that fallback rather than to a bare identifier — the whole
// point of the `@kermanych/core` i18n-codes contract.
import type { ManagementRejection, Notice, NoticeParams } from '@kermanych/core';

// The two capabilities we need off a vue-i18n composer, named structurally so this module
// works with both `useI18n()` (in a component) and the global `i18n.global` (in a store or
// the api client). `t`'s third positional argument is vue-i18n's plural choice.
export type Translator = {
  t: (key: string, named?: Record<string, unknown>, plural?: number) => string;
  te: (key: string) => boolean;
};

// A notice's localized line. A `trigger_launches_agent` notice carries the raw agent id in
// `params.agent`; the label lives in the UI's own catalog (`agents.role.<id>`), so it is
// resolved here before the message interpolates it. `params.count`, when present, drives the
// message's plural form.
export function localizeNotice(tr: Translator, notice: Notice): string {
  const key = `notices.${notice.code}`;
  if (!notice.code || !tr.te(key)) return notice.text;
  const params: NoticeParams = { ...notice.params };
  if (typeof params.agent === 'string') {
    const roleKey = `agents.role.${params.agent}`;
    if (tr.te(roleKey)) params.agent = tr.t(roleKey);
  }
  // A notice that wraps a coded failure (`trigger_agent_launch_failed`) carries that failure's
  // own code and params beside its `reason` prose, so the reason is worded in the locale too.
  if (typeof params.reasonCode === 'string') {
    params.reason = localizeError(tr, params.reasonCode, nestedParams(params.reasonParams), String(params.reason ?? ''));
    delete params.reasonCode;
    delete params.reasonParams;
  }
  return typeof params.count === 'number' ? tr.t(key, params, params.count) : tr.t(key, params);
}

// `reasonParams` travels as JSON: notice params are flat strings and numbers.
function nestedParams(raw: unknown): NoticeParams | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as NoticeParams) : undefined;
  } catch {
    return undefined;
  }
}

// A management action-rejection's localized line. Mirrors `localizeNotice`: resolve
// `rejections.<code>` with the rejection's `params`, and FALL BACK to the server's Ukrainian
// `text` when this build has no translation for the code — so a rejection is never shown as a
// bare identifier. Unlike a notice, `code` is always present, but `te` is still checked
// because an older UI bundle may not carry the newest code's message.
export function localizeRejection(tr: Translator, rejection: ManagementRejection): string {
  const key = `rejections.${rejection.code}`;
  if (!tr.te(key)) return rejection.text;
  return tr.t(key, { ...rejection.params });
}

// An HTTP error's localized message, falling back to the server's Ukrainian sentence when
// the build does not know the code. A validation refusal an endpoint passes through from core
// (the schedules api's 400, docs/specs/2026-11-06-scheduled-tasks.md) carries a rejection code,
// worded under `rejections.` like the ones a chat reply lists.
export function localizeError(tr: Translator, code: string | undefined, params: NoticeParams | undefined, fallback: string): string {
  if (!code) return fallback;
  const key = tr.te(`errors.${code}`) ? `errors.${code}` : `rejections.${code}`;
  if (!tr.te(key)) return fallback;
  const named: NoticeParams = { ...params };
  // `investigation_access`: the MCP servers that need an OAuth sign-in come as bare names, the ones
  // whose token was rejected as `name=VAR` (`name=` for a token written in the header itself). Both
  // are worded here, after the ones that failed with an error of their own.
  const worded: string[] = [];
  if (typeof named.oauth === 'string' && named.oauth) {
    worded.push(...named.oauth.split(', ').map((name) => tr.t('errors.mcpServerSignIn', { name })));
    delete named.oauth;
  }
  if (typeof named.tokens === 'string' && named.tokens) {
    for (const entry of named.tokens.split(', ')) {
      const eq = entry.lastIndexOf('=');
      const name = entry.slice(0, eq);
      const varName = entry.slice(eq + 1);
      worded.push(varName ? tr.t('errors.mcpServerToken', { name, var: varName }) : tr.t('errors.mcpServerTokenLiteral', { name }));
    }
    delete named.tokens;
  }
  if (worded.length) named.servers = [named.servers, ...worded].filter(Boolean).join('; ');
  return tr.t(key, named);
}
