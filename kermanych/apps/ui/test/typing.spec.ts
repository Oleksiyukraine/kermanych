// @vitest-environment happy-dom
// Opening a session puts the caret in its composer, so an empty composer must leave the window's
// shortcuts on, and a composer with text must not.
import { describe, expect, it } from 'vitest';
import { isField, isTyping } from '../src/lib/typing';

function textarea(className: string, value: string): HTMLTextAreaElement {
  const el = document.createElement('textarea');
  el.className = className;
  el.value = value;
  return el;
}

describe('isTyping', () => {
  it('is off in an empty session composer and on once it holds text', () => {
    expect(isTyping(textarea('k-composer__field mono', ''))).toBe(false);
    expect(isTyping(textarea('k-composer__field mono', 'a'))).toBe(true);
  });

  it('is on in any other field, empty or not', () => {
    expect(isTyping(textarea('', ''))).toBe(true);
    expect(isTyping(document.createElement('input'))).toBe(true);
  });

  it('is off outside a field', () => {
    expect(isTyping(document.createElement('button'))).toBe(false);
    expect(isTyping(null)).toBe(false);
    expect(isTyping(window)).toBe(false);
  });
});

describe('isField', () => {
  it('counts an empty session composer, so ⌘⌫ in it never deletes the agent', () => {
    expect(isField(textarea('k-composer__field mono', ''))).toBe(true);
  });
});
