import { describe, expect, it } from 'vitest';
import { tokenChoices } from '../src/lib/token-sources';

describe('tokenChoices', () => {
  it('offers a token shared by several projects once, naming them all', () => {
    expect(
      tokenChoices(
        [
          { id: 'a', name: 'BE', token: 't1', provider: 'github' },
          { id: 'b', name: 'Landing', token: 't2', provider: 'github' },
          { id: 'c', name: 'FE', token: 't1', provider: 'github' },
        ],
        'github',
      ),
    ).toEqual([
      { id: 'a', label: 'BE, FE', token: 't1' },
      { id: 'b', label: 'Landing', token: 't2' },
    ]);
  });

  it('leaves out projects of another provider and keeps those whose provider is unknown', () => {
    const sources = [
      { id: 'a', name: 'BE', token: 't1', provider: 'gitlab' as const },
      { id: 'b', name: 'FE', token: 't2' },
    ];
    expect(tokenChoices(sources, 'github').map((c) => c.id)).toEqual(['b']);
    expect(tokenChoices(sources, 'gitlab').map((c) => c.id)).toEqual(['a', 'b']);
  });
});
