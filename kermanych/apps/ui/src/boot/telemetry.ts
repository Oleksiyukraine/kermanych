// apps/ui/src/boot/telemetry.ts
// Product analytics (lib/telemetry.ts) and the local counter of feature use beside it. Before `supabase`, so the restored session's user is
// identified by the time the first event goes out.
import { watch } from 'vue';
import { defineBoot } from '#q-app/wrappers';
import { api } from '../lib/api';
import { locale } from '../lib/locale';
import { TELEMETRY_CONFIGURED, captureError, initTelemetry, onFeatureUse, setUiLanguage } from '../lib/telemetry';

export default defineBoot(({ app }) => {
  const client = window.kermanych ? 'desktop' : 'web';
  initTelemetry({ appVersion: process.env.APP_VERSION, client, uiLanguage: locale.value });
  // Fire and forget: a use that was not counted is no reason to stop or tell anybody.
  onFeatureUse((feature) => void api.featureUsed(feature, client).catch(() => undefined));
  watch(locale, (l) => setUiLanguage(l));
  // A render or watcher error never reaches window.onerror in a production build (Vue only logs
  // it), so PostHog's own exception autocapture would miss it. Installed only on a configured
  // build: it replaces Vue's default, which rethrows in dev.
  if (TELEMETRY_CONFIGURED) {
    app.config.errorHandler = (err, _instance, info) => {
      console.error(err);
      captureError(err, { source: 'vue', vue_info: info });
    };
  }
});
