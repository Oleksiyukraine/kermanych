<template>
  <AuthLoader v-if="busy" />
  <main v-else class="login">
    <section class="login__card">
      <h1 class="login__brand">KERMANYCH</h1>
      <template v-if="waiting">
        <div class="login__offline" role="status">
          <p class="login__offline-title">{{ t('common.login.offlineTitle') }}</p>
          <p class="login__hint">{{ t('common.login.offlineText') }}</p>
        </div>
        <KBtn variant="primary" :loading="retrying || auth.resumed" @click="retry()">
          {{ t('common.login.offlineRetry') }}
        </KBtn>
        <p class="login__hint">{{ t('common.login.otherAccount') }}</p>
      </template>
      <p v-else class="login__hint">
        {{ t('common.login.hint') }}
      </p>
      <div class="login__providers">
        <KBtn
          v-for="(p, i) in auth.signInProviders"
          :key="p"
          :variant="i === 0 && !waiting ? 'primary' : 'secondary'"
          @click="signIn(p)"
        >
          {{ t('common.login.signInWith', { provider: PROVIDER_LABEL[p] }) }}
        </KBtn>
      </div>
      <p v-if="error" class="login__error" role="alert">{{ error }}</p>
    </section>
  </main>
</template>

<script setup lang="ts">
// The only screen reachable without a Supabase session. One button per git host the
// Supabase project has switched on (stores/auth.ts signInProviders): GitHub always, GitLab and
// Bitbucket once enabled there. In the browser this redirects away and comes back signed in;
// in Electron the store routes through the loopback bridge instead.
//
// It also waits out a start without a network (stores/auth.ts awaitingNetwork): the session is
// saved, so the card says the app will sign in by itself, and the sign-in buttons stay below.
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAuth, type SignInProvider } from 'stores/auth';
import KBtn from 'components/kit/KBtn.vue';
import AuthLoader from 'components/auth/AuthLoader.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { scrub, track } from '../lib/telemetry';

// Brand names, not translated.
const PROVIDER_LABEL: Record<SignInProvider, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
};

const auth = useAuth();
const busy = ref(false);
const error = ref<string | null>(null);
const { t } = useI18n();

// `resumed` keeps the card as it is until the router has left for the last page.
const waiting = computed(() => auth.awaitingNetwork || auth.resumed);
const { run: retry, busy: retrying } = useAsyncAction(async () => {
  if (!(await auth.retrySession())) throw new Error(t('common.login.stillOffline'));
});

// The whole wait is AuthLoader: in the browser until the page navigates away to the git host, in
// Electron until the session exists. Success leaves `busy` up — the `auth.user` watcher in
// router/index.ts moves off /login only after the store adopted the session, and dropping
// the loader on the exchange alone flashed this card in between. A failure (the 120 s
// loopback timeout included) brings the card back with the error.
async function signIn(provider: SignInProvider): Promise<void> {
  busy.value = true;
  error.value = null;
  track('sign_in_started', { provider });
  try {
    await auth.signIn(provider);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    track('sign_in_failed', { provider, error: scrub(error.value) });
    busy.value = false;
  }
}
</script>

<style scoped lang="scss">
.login {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--k-canvas);
  padding: 24px;
}

.login__card {
  width: 100%;
  max-width: 380px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 32px;
  background: var(--k-surface);
  border: 1px solid var(--k-line-strong);
  border-radius: var(--k-r-lg);
}

.login__brand {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0.14em;
  color: var(--k-text);
}

.login__hint {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 13px;
  line-height: 1.6;
  color: var(--k-muted);
}

.login__offline {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.login__offline-title {
  margin: 0;
  font-family: var(--k-font-ui);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--k-text);
}

.login__providers {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.login__error {
  margin: 0;
  font-family: var(--k-font-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--k-accent);
}
</style>
