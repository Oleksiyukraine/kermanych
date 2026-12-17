import { describe, it, expect } from 'vitest';
import { PIXEL_CELL, pixelLogo, pixelWord } from '../src/lib/pixel-word';

// A letter missing from GLYPHS silently leaves a blank cell in the sign-in loader's word.
describe('pixelWord', () => {
  it.each(['uk', 'en'] as const)('lights every letter of the %s logo', (locale) => {
    const word = pixelLogo(locale);
    const { pixels } = pixelWord(word);
    const litCells = new Set(
      pixels.filter((p) => p.kind !== 'noise').map((p) => Math.floor(p.x / PIXEL_CELL / 6)),
    );
    expect([...litCells].sort((a, b) => a - b)).toEqual([...word].map((_, i) => i));
  });
});
