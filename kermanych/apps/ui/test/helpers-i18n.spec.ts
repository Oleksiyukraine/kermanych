import { describe, expect, it } from 'vitest';
import { DEFAULT_COMMANDS, DEFAULT_HELPERS } from '@kermanych/core';
import { uk } from '../src/i18n/uk';
import { en } from '../src/i18n/en';

// A helper or command is named in core and worded here: one added to core without its picker
// title and hint would render a raw key in the composer's «/» panel and the Helpers reference.
const DICTS = { uk, en } as const;
type Entry = { label?: unknown; hint?: unknown } | undefined;

describe.each(Object.entries(DICTS))('the %s dictionary', (_locale, dict) => {
  const picker = dict.kit.helperPicker as unknown as { helpers: Record<string, Entry>; commands: Record<string, Entry> };

  it.each(DEFAULT_HELPERS.map((h) => h.name))('words the helper /%s', (name) => {
    const entry = picker.helpers[name];
    expect(typeof entry?.label === 'string' && entry.label.trim()).toBeTruthy();
    expect(typeof entry?.hint === 'string' && entry.hint.trim()).toBeTruthy();
  });

  it.each(DEFAULT_COMMANDS.map((c) => c.name))('words the command /%s', (name) => {
    const entry = picker.commands[name];
    expect(typeof entry?.label === 'string' && entry.label.trim()).toBeTruthy();
    expect(typeof entry?.hint === 'string' && entry.hint.trim()).toBeTruthy();
  });
});

describe('the English picker', () => {
  it('has no Ukrainian left in a helper or command title or hint', () => {
    const { helpers, commands } = en.kit.helperPicker;
    for (const entry of [...Object.values(helpers), ...Object.values(commands)]) {
      expect(`${entry.label} ${entry.hint}`).not.toMatch(/[\u0400-\u04FF]/);
    }
  });
});
