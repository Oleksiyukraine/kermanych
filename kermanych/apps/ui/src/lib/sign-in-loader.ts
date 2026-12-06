// The sign-in loader (components/auth/AuthLoader.vue) stays on screen at least
// SIGN_IN_LOADER_MIN_MS, so a fast sign-in does not blink the pixel word and the quote away
// before they can be seen. The loader marks when it appeared; the router waits out the rest
// before it leaves /login or /auth/callback (router/index.ts).

export const SIGN_IN_LOADER_MIN_MS = 3000;

let shownAt: number | null = null;

/** The loader appeared (`at`) or left the screen (`null`). */
export function markSignInLoader(at: number | null): void {
  shownAt = at;
}

/** Resolves once the loader on screen has been shown its minimum time; at once when none is. */
export function signInLoaderHold(): Promise<void> {
  const left = shownAt === null ? 0 : SIGN_IN_LOADER_MIN_MS - (performance.now() - shownAt);
  const { promise, resolve } = Promise.withResolvers<void>();
  if (left > 0) setTimeout(resolve, left);
  else resolve();
  return promise;
}

/**
 * The engineers' quotes the loader shows under the word. Each id is `common.login.quotes.<id>`
 * with `text` and `author` in every locale (i18n-completeness test).
 */
export const SIGN_IN_QUOTES = [
  'vonKarman',
  'korolyov',
  'yevhenPaton',
  'kondratyuk',
  'borysPaton',
  'glushkov',
  'lyulka',
  'romankiw',
  'lebedev',
  'seneca',
  'daVinci',
  'edison',
  'ford',
  'kay',
  'jobs',
] as const;

export type SignInQuote = (typeof SIGN_IN_QUOTES)[number];

// One quote per launch. A start-up can put several loaders on screen one after another — the
// splash, the sign-in wait on /login, the OAuth redirect landing on /auth/callback (a new page
// load in the browser), a reload — and a new random pick for each changed the quote before it
// could be read. Kept in sessionStorage so a page load within the same window or tab keeps it;
// a new launch (or tab) picks again.
const QUOTE_KEY = 'kermanych.signInQuote';
let launchQuote: SignInQuote | undefined;

/** The quote of this launch: picked at random on the first call, the same one after that. */
export function signInQuote(): SignInQuote {
  if (launchQuote) return launchQuote;
  const stored = readStoredQuote();
  if (stored) return (launchQuote = stored);
  const picked = SIGN_IN_QUOTES[Math.floor(Math.random() * SIGN_IN_QUOTES.length)] ?? SIGN_IN_QUOTES[0];
  try {
    sessionStorage.setItem(QUOTE_KEY, picked);
  } catch {
    /* storage unavailable: the quote holds for this page load only */
  }
  return (launchQuote = picked);
}

function readStoredQuote(): SignInQuote | undefined {
  try {
    const id = sessionStorage.getItem(QUOTE_KEY);
    return SIGN_IN_QUOTES.find((q) => q === id);
  } catch {
    return undefined;
  }
}
