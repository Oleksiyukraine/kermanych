import { describe, expect, it } from 'vitest';
import { uk } from '../src/i18n/uk';
import { en } from '../src/i18n/en';
import { localizeError, localizeNotice, type Translator } from '../src/lib/i18n-coded';

// Resolves against the real catalogue, so a key without a message shows up as itself.
function translator(catalog: unknown): Translator {
  const lookup = (key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], catalog);
  return {
    te: (key) => typeof lookup(key) === 'string',
    t: (key, named = {}) => {
      const msg = lookup(key);
      return typeof msg === 'string' ? msg.replace(/\{(\w+)\}/g, (_, name: string) => String(named[name] ?? `{${name}}`)) : key;
    },
  };
}
const CYRILLIC = /[А-яІіЇїЄєҐґ]/;

describe('localizeNotice', () => {
  it('words the coded failure a trigger notice wraps, not only its frame', () => {
    const notice = {
      text: 'тригер «Ревізія» не запустив агента: агента «deploy» не існує',
      code: 'trigger_agent_launch_failed' as const,
      params: { trigger: 'Ревізія', reason: 'агента «deploy» не існує', reasonCode: 'trigger_agent_unknown', reasonParams: JSON.stringify({ agent: 'deploy' }) },
    };
    expect(localizeNotice(translator(en), notice)).toBe('trigger “Ревізія” failed to launch its agent: there is no agent “deploy”');
    expect(localizeNotice(translator(uk), notice)).toBe('тригер «Ревізія» не запустив агента: агента «deploy» не існує');
  });

  it('keeps the reason prose when the failure carried no code', () => {
    const notice = { text: 'x', code: 'trigger_agent_launch_failed' as const, params: { trigger: 'T', reason: 'nothing to review' } };
    expect(localizeNotice(translator(en), notice)).toBe('trigger “T” failed to launch its agent: nothing to review');
  });
});

describe('localizeError', () => {
  it('words the MCP servers that wait for a sign-in, after the ones that failed', () => {
    const text = localizeError(translator(en), 'investigation_access', { servers: 'cloudwatch: HTTP 500', oauth: 'dev-db, sentry' }, 'Не всі…');
    expect(text).toBe('Not every ticked MCP server answers: cloudwatch: HTTP 500; dev-db: OAuth sign-in required; sentry: OAuth sign-in required.');
    expect(text).not.toMatch(CYRILLIC);
    expect(localizeError(translator(uk), 'investigation_access', { servers: '', oauth: 'dev-db' }, '')).toBe(
      'Не всі відмічені MCP-сервери відповідають: dev-db: потрібен вхід (OAuth).',
    );
  });

  it('words the MCP servers whose token was rejected, by the variable to replace or the header', () => {
    const text = localizeError(translator(en), 'investigation_access', { servers: 'cloudwatch: HTTP 500', oauth: 'sentry', tokens: 'supabase=SUPABASE_MCP_TOKEN, linear=' }, 'Не всі…');
    expect(text).toMatch(/^Not every ticked MCP server answers: cloudwatch: HTTP 500; sentry: OAuth sign-in required; supabase: the server rejected the token from SUPABASE_MCP_TOKEN, .*; linear: the server rejected the token in the Authorization header, /);
    expect(text).not.toMatch(CYRILLIC);
  });
});
