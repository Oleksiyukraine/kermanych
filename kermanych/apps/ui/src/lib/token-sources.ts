import { parseRemote } from '@kermanych/core';

/** A project bound on this machine whose `.env` has `GIT_TOKEN`; `host` is the one its remote names. */
export type TokenSource = { id: string; name: string; token: string; host: string | undefined };

/** The web host of a project's remote, also when its name says no provider; undefined without a remote. */
export function tokenHostOf(remoteUrl: string | undefined | null): string | undefined {
  // `gitlab` only because it takes any host and path depth.
  return parseRemote(remoteUrl, 'gitlab')?.host;
}

/** One token the wizard offers: `id` is the first project holding it, `label` names them all. */
export type TokenChoice = { id: string; label: string; token: string };

// People paste one token into many projects, so the choice is per token, not per project. Picking
// one sends it to `host` at once, so only a token of a project on that very host is offered.
export function tokenChoices(sources: readonly TokenSource[], host: string): TokenChoice[] {
  const byToken = new Map<string, TokenChoice>();
  for (const s of sources) {
    if (s.host !== host) continue;
    const same = byToken.get(s.token);
    if (same) same.label += `, ${s.name}`;
    else byToken.set(s.token, { id: s.id, label: s.name, token: s.token });
  }
  return [...byToken.values()];
}
