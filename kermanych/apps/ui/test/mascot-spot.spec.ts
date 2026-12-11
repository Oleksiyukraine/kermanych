// @vitest-environment happy-dom
// assistantMascotSpot reads localStorage at module load, so each case re-imports a fresh module.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const KEY = 'kermanych.assistant.mascot-spot';

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe('assistantMascotSpot', () => {
  it('starts on the default edge spot when nothing is stored', async () => {
    const { assistantMascotSpot } = await import('../src/stores/assistant-overlay');
    expect(assistantMascotSpot.value).toBeNull();
  });

  it('keeps a dropped spot for the next load', async () => {
    const first = await import('../src/stores/assistant-overlay');
    first.assistantMascotSpot.value = { x: 0.25, y: 0.75 };
    await nextTick();

    vi.resetModules();
    const second = await import('../src/stores/assistant-overlay');
    expect(second.assistantMascotSpot.value).toEqual({ x: 0.25, y: 0.75 });
  });

  it('reads a stored spot outside the window as its nearest edge', async () => {
    localStorage.setItem(KEY, JSON.stringify({ x: 1.4, y: -0.2 }));
    const { assistantMascotSpot } = await import('../src/stores/assistant-overlay');
    expect(assistantMascotSpot.value).toEqual({ x: 1, y: 0 });
  });

  it.each(['', 'garbage', '{"x":"1","y":0}', '{"x":0.5}', 'null', '{"x":null,"y":0.2}'])(
    'reads an unrecognised value %j as the default spot',
    async (raw) => {
      localStorage.setItem(KEY, raw);
      const { assistantMascotSpot } = await import('../src/stores/assistant-overlay');
      expect(assistantMascotSpot.value).toBeNull();
    },
  );
});
