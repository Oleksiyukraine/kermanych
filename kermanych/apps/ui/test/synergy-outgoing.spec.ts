import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';
import { SYNERGY_CONTEXT_MARK, synergyRequestOf } from '@kermanych/core';
import { uk } from '../src/i18n/uk';
import type { TrayPick } from '../src/lib/browser-picks';
import type { Translator } from '../src/lib/i18n-coded';
import { synergyOutgoing } from '../src/lib/synergy-outgoing';

const { global } = createI18n({ legacy: false, locale: 'uk', messages: { uk } });
const translate = global.t as unknown as (key: string, named: Record<string, unknown>) => string;
const tr: Translator = { t: (key, named) => translate(key, named ?? {}), te: (key) => global.te(key) };

// «Синергія», decision 8 (docs/specs/2026-11-06-synergy.md): what a request to a Синергія
// session carries, whichever way it was sent.
function pick(comment = ''): TrayPick {
  return {
    id: Math.random().toString(36),
    comment,
    pick: {
      url: 'http://localhost:5173/users/42',
      selector: 'main > button.save',
      tag: 'BUTTON',
      text: 'Зберегти',
      html: '',
      styles: {},
      rect: { x: 0, y: 0, width: 10, height: 10 },
      viewport: { width: 1280, height: 800 },
      scroll: { x: 0, y: 0 },
      more: false,
      screenshot: { data: 'iVBORw0KGgo=', mimeType: 'image/png', path: '/tmp/p.png' },
    },
  };
}

const PAGE = 'http://localhost:5173/users/42';

describe('synergyOutgoing', () => {
  it('adds the current page to a typed request with an empty tray', () => {
    const out = synergyOutgoing('прибери кнопку', [], { page: PAGE, picks: [] }, tr);
    expect(synergyRequestOf(out.text)).toEqual({ request: 'прибери кнопку', page: PAGE });
    expect(out.images).toEqual([]);
  });

  it('attaches the picks and their crops after the operator’s images, with the general comment', () => {
    const own = { data: 'AAAA', mimeType: 'image/png' as const };
    const out = synergyOutgoing('оце перемісти ліворуч', [own], { page: PAGE, picks: [pick()], note: 'обидві' }, tr);
    expect(synergyRequestOf(out.text).request).toBe('оце перемісти ліворуч');
    expect(out.text).toContain(SYNERGY_CONTEXT_MARK);
    expect(out.text).toContain('Загальний коментар: обидві');
    expect(out.text).toContain('main > button.save');
    expect(out.images).toEqual([own, { data: 'iVBORw0KGgo=', mimeType: 'image/png' }]);
  });

  it('makes the tray’s comment the request when nothing was typed («Надіслати агенту»), not repeating it', () => {
    const out = synergyOutgoing('', [], { page: PAGE, picks: [pick()], note: 'прибери це' }, tr);
    expect(synergyRequestOf(out.text).request).toBe('прибери це');
    expect(out.text).not.toContain('Загальний коментар');
  });

  it('leaves a message with no page and no picks as the words alone', () => {
    expect(synergyOutgoing(' зроби темнішим ', [], { picks: [] }, tr).text).toBe('зроби темнішим');
  });
});
