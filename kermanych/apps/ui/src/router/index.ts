import { watch } from 'vue';
import { defineRouter } from '#q-app/wrappers';
import {
  START_LOCATION,
  createMemoryHistory,
  createRouter,
  createWebHashHistory,
  createWebHistory,
} from 'vue-router';
import routes from './routes';
import { useAuth } from '../stores/auth';
import { signInLoaderHold } from '../lib/sign-in-loader';
import { track, trackScreen } from '../lib/telemetry';

export default defineRouter(({ store }) => {
  const createHistory = process.env.SERVER
    ? createMemoryHistory
    : process.env.VUE_ROUTER_MODE === 'history'
      ? createWebHistory
      : createWebHashHistory;

  const Router = createRouter({
    scrollBehavior: () => ({ left: 0, top: 0 }),
    routes,

    // Leave as is and change quasar.config.ts -> build -> vueRouterMode instead.
    history: createHistory(process.env.VUE_ROUTER_BASE),
  });

  // The page the operator was last on, when it still exists and needs a session.
  const lastPage = (): string | undefined => {
    const last = readLastRoute();
    if (!last || last === '/') return undefined;
    const { matched } = Router.resolve(last);
    return matched.length && !matched.some((r) => r.meta.public === true) ? last : undefined;
  };

  // Auth gate. `ready` resolves once boot/supabase.ts has read the persisted
  // session, so a signed-in user never sees /login flash by. The pinia instance
  // comes from defineRouter's context because guards run outside a component.
  let watching = false;
  Router.beforeEach(async (to, from) => {
    const auth = useAuth(store);
    await auth.ready;

    // The session changing must move the app on its own — neither sign-in nor
    // sign-out navigates, so beforeEach would never run. Installed on the first
    // navigation so the store is guaranteed to exist.
    if (!watching) {
      watching = true;
      watch(
        () => auth.user,
        (u) => {
          const at = Router.currentRoute.value.name;
          if (u) {
            // Gained a session: leave the signed-out screens. This is what ends
            // the OAuth round trip in BOTH builds — the browser tab that came
            // back to /auth/callback, and Electron sitting on /login while
            // exchangeCodeForSession resolved in place. The sign-in loader gets
            // its minimum time first; the session or the route may change meanwhile.
            //
            // A saved session that waited for the network comes back here too. That is no
            // sign-in: nothing is recorded, and the operator returns to the last page.
            if (at === 'login' || at === 'auth-callback') {
              if (!auth.resumed) track('sign_in_completed', { provider: auth.signInProvider });
              void signInLoaderHold().then(() => {
                const still = Router.currentRoute.value.name;
                if (auth.user && (still === 'login' || still === 'auth-callback')) {
                  void Router.replace((auth.resumed && lastPage()) || { name: 'agents' });
                }
              });
            }
            return;
          }
          // Lost it — on sign-out, or when a 401 from the local api forces one.
          if (at !== 'login') void Router.replace({ name: 'login' });
        },
      );
    }

    const isPublic = to.matched.some((r) => r.meta.public === true);
    if (!auth.user && !isPublic) return { name: 'login' };
    // A restart opens the app at «/»; the first navigation goes back to the page the operator
    // was last on instead. A reload (⌘R) keeps its hash and never lands here with «/».
    if (from === START_LOCATION && auth.user && to.fullPath === '/') {
      const last = lastPage();
      if (last) return last;
    }
    // Already signed in: the signed-out screens have nothing to show. Covers a
    // persisted session landing straight on /auth/callback, where no `user`
    // transition happens for the watcher to see.
    if (auth.user && (to.name === 'login' || to.name === 'auth-callback')) {
      // The browser build's OAuth return: the session was read before this first navigation.
      if (to.name === 'auth-callback') track('sign_in_completed', { provider: auth.signInProvider });
      return { name: 'agents' };
    }
    return true;
  });

  Router.afterEach((to) => {
    if (!to.matched.some((r) => r.meta.public === true)) writeLastRoute(to.fullPath);
    // Product analytics: the route's name and its section, never its other params or query.
    const section = to.params.section;
    trackScreen(String(to.name ?? 'unknown'), typeof section === 'string' && section ? section : undefined);
  });

  return Router;
});

// The last signed-in page, for the restart above. Guarded: refused storage only means the app
// opens on its first page, as before.
const LAST_ROUTE_KEY = 'kermanych.lastRoute';
function readLastRoute(): string | null {
  try {
    return localStorage.getItem(LAST_ROUTE_KEY);
  } catch {
    return null;
  }
}
function writeLastRoute(path: string): void {
  try {
    localStorage.setItem(LAST_ROUTE_KEY, path);
  } catch {
    /* storage unavailable */
  }
}
