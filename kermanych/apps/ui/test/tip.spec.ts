// @vitest-environment happy-dom
// v-tip's bubble against the session browser's view: Electron paints that view above the whole
// DOM, so a bubble placed under it is invisible (the Синергія card's spend tooltip was).
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DirectiveBinding, ObjectDirective } from 'vue';
import { setTipKeepOut, tip } from '../src/lib/tip';

// happy-dom lays nothing out: the bubble is NATURAL_W wide unless its inline max-width is
// narrower, and wraps to more lines as it narrows.
const NATURAL_W = 280;
const LINE_H = 15;
const VIEW = { x: 200, y: 100, width: 1000, height: 700 };

beforeAll(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  const width = (el: HTMLElement): number => {
    const max = parseFloat(el.style.maxWidth);
    return Number.isNaN(max) ? NATURAL_W : Math.min(max, NATURAL_W);
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('k-tip') ? width(this) : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('k-tip') ? Math.ceil(NATURAL_W / width(this)) * LINE_H + 12 : 0;
    },
  });
});

afterEach(() => {
  setTipKeepOut(null);
  document.body.innerHTML = '';
});

function control(rect: { left: number; top: number; width: number; height: number }, modifiers: Record<string, boolean> = {}): HTMLElement {
  const el = document.createElement('span');
  el.getBoundingClientRect = () => new DOMRect(rect.left, rect.top, rect.width, rect.height);
  document.body.appendChild(el);
  const directive = tip as ObjectDirective<HTMLElement, string | undefined>;
  directive.mounted!(el, { value: 'MegaSuperModel · 1.2M ток · $3.40', modifiers } as DirectiveBinding<string>, null!, null);
  return el;
}

function hover(el: HTMLElement): { left: number; top: number; width: number; height: number; side: string | undefined } {
  el.dispatchEvent(new FocusEvent('focusin'));
  const b = document.querySelector<HTMLElement>('.k-tip')!;
  el.dispatchEvent(new FocusEvent('focusout'));
  return { left: parseFloat(b.style.left), top: parseFloat(b.style.top), width: b.offsetWidth, height: b.offsetHeight, side: b.dataset.side };
}

describe('v-tip with marks', () => {
  it('draws each mark before its meaning, and none once the value is plain text again', () => {
    const el = document.createElement('button');
    document.body.appendChild(el);
    const directive = tip as ObjectDirective<HTMLElement, unknown>;
    const bind = (value: unknown) => ({ value, modifiers: {} }) as DirectiveBinding<unknown>;
    directive.mounted!(el, bind({ text: 'Acme', rows: [{ mark: 'input', text: 'чекає: 1' }, { mark: 'running', text: 'працює: 2' }] }), null!, null);
    el.dispatchEvent(new FocusEvent('focusin'));
    const bubble = document.querySelector<HTMLElement>('.k-tip')!;
    expect([...bubble.querySelectorAll('.k-tip__row')].map((r) => [r.firstElementChild!.className, r.textContent])).toEqual([
      ['k-tip__mark k-tip__mark--input', 'чекає: 1'],
      ['k-tip__mark k-tip__mark--running', 'працює: 2'],
    ]);
    directive.updated!(el, bind('Acme · нічого'), null!, null!);
    expect(bubble.innerHTML).toBe('Acme · нічого');
    directive.unmounted!(el, bind(undefined), null!, null);
  });
});

describe('v-tip around the session browser view', () => {
  it('keeps the bubble of a control left of the view on its side, narrowed to fit', () => {
    setTipKeepOut(VIEW);
    // A narrow card list beside the view: right-aligned, the bubble would hit the window's left
    // edge and run on under the view.
    const b = hover(control({ left: 160, top: 300, width: 16, height: 16 }));
    expect(b.left).toBeGreaterThanOrEqual(8);
    expect(b.left + b.width).toBeLessThanOrEqual(VIEW.x);
    expect(b.side).toBe('bottom');
  });

  it('flips the bubble of a control just above the view to above the control', () => {
    setTipKeepOut(VIEW);
    const b = hover(control({ left: 600, top: 60, width: 30, height: 30 }));
    expect(b.side).toBe('top');
    expect(b.top + b.height).toBeLessThanOrEqual(60);
  });

  it('places as before once the view is parked, without the earlier squeeze', () => {
    const el = control({ left: 160, top: 300, width: 16, height: 16 });
    setTipKeepOut(VIEW);
    hover(el);
    setTipKeepOut(null);
    const b = hover(el);
    expect(b.width).toBe(NATURAL_W);
    expect(b.left).toBe(8);
    expect(b.top).toBe(324);
  });
});

// KInfoTip's whole job is to show its text: the click that asks for it must not take it away,
// while an action control's click still drops a bubble that its action may have made stale.
describe('v-tip on a click', () => {
  const shown = (): boolean => !!document.querySelector('.k-tip')?.classList.contains('k-tip--on');

  it('keeps the bubble of a .sticky control and hides an ordinary one', () => {
    const info = control({ left: 160, top: 300, width: 16, height: 16 }, { sticky: true });
    info.dispatchEvent(new FocusEvent('focusin'));
    info.dispatchEvent(new MouseEvent('click'));
    expect(shown()).toBe(true);

    const action = control({ left: 200, top: 300, width: 16, height: 16 });
    action.dispatchEvent(new FocusEvent('focusin'));
    action.dispatchEvent(new MouseEvent('click'));
    expect(shown()).toBe(false);
  });
});
