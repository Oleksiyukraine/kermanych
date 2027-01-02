// apps/ui/src/stores/release-slack.ts
// Release notes → Slack: the workspace's release-notes channel (a cloud row, owner-set) and
// THIS member's Slack account on this machine (a user token in the local api's registry),
// keyed by workspace for the reason stores/release-notes.ts is.
//
// A note is posted by the local api with the member's own Slack user token, so it appears
// in Slack under their name. Connecting that account is OAuth with PKCE through the
// desktop app's loopback (window.kermanych.startOAuth): the api builds the URL and keeps
// the verifier, main opens the system browser and catches the redirect, the api trades the
// code. The browser build has no loopback, so it can read the setting but not connect.
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import type { ReleaseNotesSlack } from '@kermanych/cloud';
import { getReleaseNotesSlack } from '@kermanych/cloud';
import { useAuth } from './auth';
import { api, ApiError, type ReleaseNoteSent, type SlackAccountStatus, type SlackChannelOption } from '../lib/api';
import { IS_PREVIEW } from '../lib/preview';
import { globalTr } from '../boot/i18n';

// What the api's Slack routes answer (403) when Slack refuses the stored token — revoked in
// Slack, an account deactivated, a rotating token past renewal (apps/api/src/http/slack.controller.ts).
const TOKEN_INVALID = 'slack token invalid';

export const useReleaseSlack = defineStore('release-slack', () => {
  const auth = useAuth();

  // `null` = loaded, no channel set; absent = not loaded yet.
  const settings = ref<Record<string, ReleaseNotesSlack | null>>({});
  const accounts = ref<Record<string, SlackAccountStatus>>({});

  // The api keeps the Slack account by user, and the channel is what this account may read
  // (docs/specs/2027-01-02-isolate-account-data-on-switch.md).
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      settings.value = {};
      accounts.value = {};
    },
    { flush: 'sync' },
  );

  // For work that awaits: taken when it starts, false once the account that started it is gone.
  function forAccount(): () => boolean {
    const mine = account;
    return () => mine === account;
  }

  const canConnect = !!window.kermanych?.startOAuth;

  async function load(workspaceId: string): Promise<void> {
    await auth.ready;
    if (IS_PREVIEW || !auth.user || !workspaceId) {
      settings.value = { ...settings.value, [workspaceId]: null };
      accounts.value = { ...accounts.value, [workspaceId]: { connected: false } };
      return;
    }
    const current = forAccount();
    // Each half on its own: an unreachable cloud must not hide this machine's account, and
    // the other way round. Both read as «not set» on failure, the Slack tile's rule.
    const [row, account] = await Promise.allSettled([
      getReleaseNotesSlack(auth.client, workspaceId),
      api.slackAccount(workspaceId),
    ]);
    if (!current()) return;
    settings.value = { ...settings.value, [workspaceId]: row.status === 'fulfilled' ? (row.value ?? null) : null };
    accounts.value = {
      ...accounts.value,
      [workspaceId]: account.status === 'fulfilled' ? account.value : { connected: false },
    };
  }

  // The OAuth round trip. `clientId` only while the owner sets the channel up (the row does
  // not exist yet, or names another app); a member authorizes the app the row names.
  async function connect(workspaceId: string, clientId?: string): Promise<SlackAccountStatus> {
    const startOAuth = window.kermanych?.startOAuth;
    if (!startOAuth) throw new Error(globalTr.t('releaseSlack.desktopOnly'));
    const current = forAccount();
    const { url } = await api.slackAccountAuthorize(workspaceId, clientId);
    const { code } = await startOAuth(url);
    // Completing it now would give this Slack account to whoever is signed in instead.
    if (!current()) throw new Error(globalTr.t('common.notify.signInFirst'));
    const connected = await api.slackAccountComplete(workspaceId, code);
    if (current()) accounts.value = { ...accounts.value, [workspaceId]: connected };
    return connected;
  }

  async function disconnect(workspaceId: string): Promise<void> {
    const current = forAccount();
    await api.slackAccountDisconnect(workspaceId);
    if (current()) accounts.value = { ...accounts.value, [workspaceId]: { connected: false } };
  }

  async function saveChannel(workspaceId: string, channelId: string): Promise<ReleaseNotesSlack> {
    const current = forAccount();
    const row = await withAccount(workspaceId, () => api.slackSetReleaseNotesChannel(workspaceId, channelId));
    if (current()) settings.value = { ...settings.value, [workspaceId]: row };
    return row;
  }

  async function removeChannel(workspaceId: string): Promise<void> {
    const current = forAccount();
    await api.slackRemoveReleaseNotesChannel(workspaceId);
    if (current()) settings.value = { ...settings.value, [workspaceId]: null };
  }

  // A token Slack refuses — revoked, or a rotating one that could no longer be renewed — is
  // forgotten, and the error says to connect again: the screen then offers «Connect» (or «Send
  // to Slack» starts the round trip) instead of failing the same way on every try.
  async function withAccount<T>(workspaceId: string, call: () => Promise<T>, reconnect = 'releaseSlack.reconnectAccount'): Promise<T> {
    const current = forAccount();
    try {
      return await call();
    } catch (e) {
      if (current() && e instanceof ApiError && e.serverMessage === TOKEN_INVALID) {
        await disconnect(workspaceId).catch(() => undefined);
        throw new Error(globalTr.t(reconnect));
      }
      throw e;
    }
  }

  // The channels this member is in — the only ones their token can post into.
  function channels(workspaceId: string): Promise<SlackChannelOption[]> {
    return withAccount(workspaceId, () => api.slackAccountChannels(workspaceId));
  }

  // Connects first when this member has no Slack account here yet, so «Send to Slack» is one
  // press for everyone.
  async function send(workspaceId: string, noteId: string): Promise<ReleaseNoteSent> {
    const current = forAccount();
    if (!accounts.value[workspaceId]?.connected) await connect(workspaceId);
    if (!current()) throw new Error(globalTr.t('common.notify.signInFirst'));
    return withAccount(workspaceId, () => api.slackSendReleaseNote(workspaceId, noteId), 'releaseSlack.reconnect');
  }

  return { settings, accounts, canConnect, load, connect, disconnect, channels, saveChannel, removeChannel, send };
});
