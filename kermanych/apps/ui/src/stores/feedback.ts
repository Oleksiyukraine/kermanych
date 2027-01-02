// «Надіслати відгук» (docs/specs/2026-11-13-feedback-form.md): whether the modal is open, and
// the draft. The draft lives here rather than in the modal so a modal closed by accident keeps
// the text and the screenshots until the report is sent (decision 6).
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import {
  FEEDBACK_MAX_IMAGE_BYTES,
  FEEDBACK_MAX_IMAGES,
  FEEDBACK_MAX_LENGTH,
  FeedbackRateLimitedError,
  sendFeedback,
  type FeedbackKind,
} from '@kermanych/cloud';
import { useImageAttach } from '../composables/useImageAttach';
import { imageToFile } from '../lib/images';
import { track } from '../lib/telemetry';
import { globalTr } from '../boot/i18n';
import { useAuth } from './auth';
import { useDraft } from './drafts';
import { useOrchestrator } from './orchestrator';
import { APP_VERSION } from './app-update';

/** What the modal knows and the store does not: where the report was written from. */
export type FeedbackContext = { screen?: string | undefined; locale?: string | undefined };

export const useFeedback = defineStore('feedback', () => {
  const auth = useAuth();
  const orch = useOrchestrator();

  const open = ref(false);
  const kind = ref<FeedbackKind>('bug');
  const message = ref('');
  // The text also outlives a restart (stores/drafts.ts); the screenshots stay in memory only.
  const draft = useDraft({ message });
  draft.bind('feedback', { message: '' });
  const attach = useImageAttach();
  // «Додати діагностику» (docs/specs/2026-12-31-app-log-diagnostics.md): exactly the text the form
  // shows and sends, null while the box is not ticked. Never kept with the draft: each time the
  // form opens, the choice is made again, over a fresh tail of the log.
  const diagnostics = ref<string | null>(null);
  let diagnosticsAsk = 0;

  // The report is one person's. The text follows the account with its draft; the rest was only here
  // (docs/specs/2027-01-02-isolate-account-data-on-switch.md).
  let account = 0;
  watch(
    () => auth.user?.id,
    () => {
      account++;
      kind.value = 'bug';
      attach.clear();
      hide();
    },
    { flush: 'sync' },
  );

  // Why the draft cannot go yet, said under the form; null when it can. An empty text is not a
  // refusal: the disabled «Надіслати» says enough.
  const refusal = computed<string | null>(() => {
    const length = message.value.trim().length;
    if (length > FEEDBACK_MAX_LENGTH) {
      return globalTr.t('feedback.tooLong', { length, max: FEEDBACK_MAX_LENGTH });
    }
    if (attach.images.value.length > FEEDBACK_MAX_IMAGES) {
      return globalTr.t('feedback.tooManyImages', { max: FEEDBACK_MAX_IMAGES });
    }
    // The base64 payload is 4/3 of the bytes; the bucket refuses anything above 10 MiB.
    const big = attach.images.value.find((img) => Math.floor((img.data.length * 3) / 4) > FEEDBACK_MAX_IMAGE_BYTES);
    if (big) return globalTr.t('feedback.imageTooLarge', { name: big.name, max: FEEDBACK_MAX_IMAGE_BYTES / 1024 / 1024 });
    return null;
  });

  const canSend = computed(() => message.value.trim().length > 0 && !refusal.value && attach.reading.value === 0);

  function show(): void {
    open.value = true;
  }

  function hide(): void {
    open.value = false;
    dropDiagnostics();
  }

  /** Tick the box: read the log's tail. A form closed meanwhile gets nothing. */
  async function attachDiagnostics(): Promise<void> {
    const logs = window.kermanych?.logs;
    if (!logs) return;
    const ask = ++diagnosticsAsk;
    const text = await logs.tail();
    if (ask === diagnosticsAsk) diagnostics.value = text;
  }

  function dropDiagnostics(): void {
    diagnosticsAsk += 1;
    diagnostics.value = null;
  }

  function clear(): void {
    draft.discard();
    kind.value = 'bug';
    message.value = '';
    attach.clear();
    // The next report is a draft again, from the blank form.
    draft.bind('feedback', { message: '' });
  }

  /** Send the draft. Throws with operator-facing text; on success clears it, closes and thanks. */
  async function send(context: FeedbackContext = {}): Promise<void> {
    if (!auth.user) throw new Error(globalTr.t('common.notify.signInFirst'));
    if (!canSend.value) return;
    const mine = account;
    try {
      await sendFeedback(
        auth.client,
        auth.user.id,
        {
          kind: kind.value,
          message: message.value,
          appVersion: APP_VERSION,
          client: window.kermanych ? 'desktop' : 'web',
          userAgent: navigator.userAgent,
          locale: context.locale,
          screen: context.screen,
          ...(diagnostics.value ? { diagnostics: diagnostics.value } : {}),
        },
        attach.images.value.map(imageToFile),
      );
    } catch (e) {
      if (e instanceof FeedbackRateLimitedError) throw new Error(globalTr.t('feedback.rateLimited'));
      throw e;
    }
    // The form already belongs to another account: its text is not the one sent.
    if (mine !== account) return;
    track('feedback_sent', { kind: kind.value, images: attach.images.value.length, screen: context.screen ?? 'unknown' });
    clear();
    hide();
    orch.notify(globalTr.t('feedback.sent'));
  }

  return {
    open,
    kind,
    message,
    images: attach.images,
    imageError: attach.error,
    reading: attach.reading,
    addImages: attach.addFiles,
    onPaste: attach.onPaste,
    onDrop: attach.onDrop,
    removeImage: attach.remove,
    diagnostics,
    attachDiagnostics,
    dropDiagnostics,
    refusal,
    canSend,
    show,
    hide,
    send,
  };
});
