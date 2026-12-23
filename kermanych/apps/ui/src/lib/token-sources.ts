import type { GitProvider } from '@kermanych/core';

/** A project bound on this machine whose `.env` has `GIT_TOKEN`; `provider` when it is known. */
export type TokenSource = { id: string; name: string; token: string; provider?: GitProvider | undefined };

/** One token the wizard offers: `id` is the first project holding it, `label` names them all. */
export type TokenChoice = { id: string; label: string; token: string };

// People paste one token into many projects, so the choice is per token, not per project. A
// token of a project on another provider cannot work here; an unknown provider stays offered.
export function tokenChoices(sources: readonly TokenSource[], provider: GitProvider): TokenChoice[] {
  const byToken = new Map<string, TokenChoice>();
  for (const s of sources) {
    if (s.provider && s.provider !== provider) continue;
    const same = byToken.get(s.token);
    if (same) same.label += `, ${s.name}`;
    else byToken.set(s.token, { id: s.id, label: s.name, token: s.token });
  }
  return [...byToken.values()];
}
