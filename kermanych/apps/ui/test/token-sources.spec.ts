import { describe, expect, it } from 'vitest';
import { tokenChoices, tokenHostOf } from '../src/lib/token-sources';

describe('tokenChoices', () => {
  it('offers a token shared by several projects once, naming them all', () => {
    expect(
      tokenChoices(
        [
          { id: 'a', name: 'BE', token: 't1', host: 'github.com' },
          { id: 'b', name: 'Landing', token: 't2', host: 'github.com' },
          { id: 'c', name: 'FE', token: 't1', host: 'github.com' },
        ],
        'github.com',
      ),
    ).toEqual([
      { id: 'a', label: 'BE, FE', token: 't1' },
      { id: 'b', label: 'Landing', token: 't2' },
    ]);
  });

  // Picking a row sends the token at once, so a row for another server would leak it there.
  it('offers a token only for the host its project is on, a self-managed GitLab apart from gitlab.com', () => {
    const sources = [
      { id: 'a', name: 'Cloud', token: 't1', host: tokenHostOf('git@gitlab.com:org/a.git') },
      { id: 'b', name: 'Own', token: 't2', host: tokenHostOf('https://gitlab.company.com/org/b.git') },
      { id: 'c', name: 'Hub', token: 't3', host: tokenHostOf('git@github.com-work:org/c.git') },
    ];
    expect(tokenChoices(sources, 'gitlab.com').map((c) => c.id)).toEqual(['a']);
    expect(tokenChoices(sources, 'gitlab.company.com').map((c) => c.id)).toEqual(['b']);
    expect(tokenChoices(sources, 'github.com').map((c) => c.id)).toEqual(['c']);
  });

  it('knows the server of a remote whose host names no provider, and offers nothing without a remote', () => {
    const sources = [
      { id: 'a', name: 'Own', token: 't1', host: tokenHostOf('git@git.company.com:org/a.git') },
      { id: 'b', name: 'Unset', token: 't2', host: tokenHostOf('https://git.company.com/org/b.git') },
      { id: 'c', name: 'Bare', token: 't3', host: tokenHostOf(undefined) },
    ];
    expect(tokenChoices(sources, 'git.company.com').map((c) => c.id)).toEqual(['a', 'b']);
    expect(tokenChoices(sources, 'gitlab.com')).toEqual([]);
  });
});
