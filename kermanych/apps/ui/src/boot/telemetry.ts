// apps/ui/src/boot/telemetry.ts
// Product analytics (lib/telemetry.ts). Before `supabase`, so the restored session's user is
// identified by the time the first event goes out.
import { watch } from 'vue';
import { defineBoot } from '#q-app/wrappers';
import { locale } from '../lib/locale';
import { TELEMETRY_CONFIGURED, captureError, initTelemetry, setUiLanguage } from '../lib/telemetry';

export default defineBoot(({ app }) => {
  initTelemetry({
    appVersion: process.env.APP_VERSION,
    client: window.kermanych ? 'desktop' : 'web',
    uiLanguage: locale.value,
  });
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
