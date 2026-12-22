// apps/ui/src/stores/git-accounts.ts
// «Git-акаунти» (docs/specs/2026-12-22-git-account-sign-in.md, decisions 6, 7, 11): this
// machine's sign-ins to GitHub, gitlab.com and Bitbucket Cloud, kept by the local api. Settings →
// «Git-акаунти» and the project wizard's step 1 both drive this store.
//
// GitHub signs in with the device flow: the api asks GitHub for a code, the operator types it on
// github.com/login/device (opened in the system browser), and the store polls the api every
// `interval` seconds until GitHub says done, expired or denied. GitLab and Bitbucket are OAuth
// through the desktop app's loopback (window.kermanych.startOAuth), the same round trip as
// stores/release-slack.ts; the browser build has no loopback and offers the token instead.
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { GitAccount, GitProvider } from '@kermanych/core';
import { api } from '../lib/api';
import { globalTr } from '../boot/i18n';

export type GitDeviceView = { userCode: string; verificationUri: string };
export type GitDeviceEnd = 'expired' | 'denied';

export const useGitAccounts = defineStore('git-accounts', () => {
  // `undefined` = not read yet; `[]` = read, nothing connected.
  const accounts = ref<GitAccount[] | undefined>(undefined);
  const loadError = ref('');
  const canOAuth = !!window.kermanych?.startOAuth;

  // The GitHub device flow in progress: the code on screen while the api polls GitHub.
  const device = ref<GitDeviceView | null>(null);
  // How the last device flow ended without an account, until the next start.
  const deviceEnd = ref<GitDeviceEnd | null>(null);
  const deviceError = ref('');
  // Bumped by every start and cancel: a poll from an older flow drops its answer.
  let flow = 0;
  let timer: number | undefined;

  // Used by the settings rows and the wizard alike.
  const byProvider = computed(() => new Map((accounts.value ?? []).map((a) => [a.provider, a])));
  function account(provider: GitProvider): GitAccount | undefined {
    return byProvider.value.get(provider);
  }

  async function load(): Promise<void> {
    try {
      accounts.value = await api.gitAccounts();
      loadError.value = '';
    } catch (e) {
      loadError.value = e instanceof Error ? e.message : String(e);
      if (accounts.value === undefined) accounts.value = [];
    }
  }

  function remember(next: GitAccount): void {
    accounts.value = [...(accounts.value ?? []).filter((a) => a.provider !== next.provider), next];
  }

  // GitHub: show the code, open the page, poll in the background. Resolves once the code is on
  // screen; the account lands in `accounts` when GitHub approves it.
  async function startGithub(): Promise<void> {
    stopPolling();
    const mine = ++flow;
    deviceEnd.value = null;
    deviceError.value = '';
    const code = await api.gitAccountDeviceStart();
    if (mine !== flow) return;
    device.value = { userCode: code.userCode, verificationUri: code.verificationUri };
    // The app routes every window.open to the system browser (external-links.ts).
    window.open(code.verificationUri, '_blank');
    schedule(mine, code.interval);
  }

  function schedule(mine: number, seconds: number): void {
    timer = window.setTimeout(() => void poll(mine), Math.max(1, seconds) * 1000);
  }

  async function poll(mine: number): Promise<void> {
    timer = undefined;
    try {
      const r = await api.gitAccountDevicePoll();
      if (mine !== flow) return;
      if (r.status === 'pending') {
        schedule(mine, r.interval);
        return;
      }
      device.value = null;
      if (r.status === 'done') remember(r.account);
      else deviceEnd.value = r.status;
    } catch (e) {
      if (mine !== flow) return;
      device.value = null;
      deviceError.value = e instanceof Error ? e.message : String(e);
    }
  }

  function stopPolling(): void {
    clearTimeout(timer);
    timer = undefined;
  }

  // «Скасувати»: stops polling; GitHub forgets the code when it expires.
  function cancelGithub(): void {
    flow++;
    stopPolling();
    device.value = null;
    deviceEnd.value = null;
    deviceError.value = '';
  }

  // GitLab / Bitbucket: the OAuth round trip through the loopback.
  async function connectOAuth(provider: 'gitlab' | 'bitbucket'): Promise<GitAccount> {
    const startOAuth = window.kermanych?.startOAuth;
    if (!startOAuth) throw new Error(globalTr.t('gitAccounts.desktopOnly'));
    const { url } = await api.gitAccountAuthorize(provider);
    const { code } = await startOAuth(url);
    const next = await api.gitAccountComplete(provider, code);
    remember(next);
    return next;
  }

  async function disconnect(provider: GitProvider): Promise<void> {
    await api.gitAccountDisconnect(provider);
    accounts.value = (accounts.value ?? []).filter((a) => a.provider !== provider);
  }

  return {
    accounts,
    loadError,
    canOAuth,
    device,
    deviceEnd,
    deviceError,
    account,
    load,
    startGithub,
    cancelGithub,
    connectOAuth,
    disconnect,
  };
});
