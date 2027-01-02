// What a person typed is kept on this device per account
// (docs/specs/2027-01-02-isolate-account-data-on-switch.md): localStorage is per origin, so two
// accounts in one window share its key space. Screen preferences (panel widths, the theme, the last
// tab) stay under plain keys.

/** The account's own key. `anon` without a user, as the onboarding keys (stores/onboarding.ts). */
export function accountKey(base: string, userId: string | undefined): string {
  return `${base}.${userId ?? 'anon'}`;
}

// The keys these entries had before they carried an account. A workspace id holds no dot, so a key
// that ends right after it has no account yet.
const UNOWNED = /^(?:kermanych\.(?:promptHistory|drafts|browser\.picks)|(?:mgmt-todo|capacity):[^.]+)$/;

/**
 * Hands the entries written before keys carried an account to `userId` — the first account to sign
 * in after the update. Called before the stores read that account's keys (stores/auth.ts).
 */
export function claimUnownedEntries(userId: string): void {
  for (const open of [() => localStorage, () => sessionStorage]) {
    try {
      const storage = open();
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '');
      for (const key of keys.filter((k) => UNOWNED.test(k))) move(storage, key, accountKey(key, userId));
    } catch {
      // storage refused: there is nothing to hand over
    }
  }
}

function move(storage: Storage, from: string, to: string): void {
  const value = storage.getItem(from);
  if (value === null) return;
  // Removed first: both copies at once may not fit the quota.
  storage.removeItem(from);
  // The account already has its own (an older build wrote the plain key again): its own stays.
  if (storage.getItem(to) !== null) return;
  try {
    storage.setItem(to, value);
  } catch {
    storage.setItem(from, value);
  }
}
