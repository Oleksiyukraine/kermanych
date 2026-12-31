// What the start-failure window shows (docs/specs/2026-12-31-first-run-diagnostics.md): one
// standalone HTML document. The api, the renderer's bundle and its messages may all be what
// failed, so nothing here depends on them. No Electron.
import type { Locale } from '@kermanych/core';

/** What a button asks main for; the page calls `window.startFailure(action)` (start-failure-preload.ts). */
export type StartFailureAction = 'copy' | 'open' | 'retry' | 'close';

type Texts = { title: string; text: string; copied: string; failed: string } & Record<StartFailureAction, string>;

const TEXTS: Record<Locale, Texts> = {
  uk: {
    title: 'Керманич не запустився',
    text: 'Спробуйте ще раз. Якщо не допоможе, скопіюйте журнал і надішліть його разом із описом проблеми: у ньому повна причина.',
    copy: 'Скопіювати журнал',
    open: 'Відкрити теку журналів',
    retry: 'Спробувати ще раз',
    close: 'Закрити',
    copied: 'Журнал скопійовано.',
    failed: 'Не вдалося: ',
  },
  en: {
    title: 'Kermanych did not start',
    text: 'Try again. If that does not help, copy the log and send it with a description of the problem: it holds the full cause.',
    copy: 'Copy the log',
    open: 'Open the log folder',
    retry: 'Try again',
    close: 'Close',
    copied: 'The log is copied.',
    failed: 'Failed: ',
  },
};

const MAX_REASON_CHARS = 300;

/** The one line of the failure a person can use; its stack is in the log. */
export function failureReason(err: unknown): string {
  const message = err instanceof Error ? err.message || err.name : String(err);
  const line = message.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > MAX_REASON_CHARS ? `${line.slice(0, MAX_REASON_CHARS)}…` : line;
}

export function failureTitle(locale: Locale): string {
  return TEXTS[locale].title;
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => ENTITIES[c]!);

// The colours of @kermanych/tokens' light and dark sets, over the canvas of the last theme used.
function palette(canvas: string): string {
  const hex = canvas.length < 7 ? [...canvas.slice(1, 4)].map((c) => c + c).join('') : canvas.slice(1, 7);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  return r * 0.299 + g * 0.587 + b * 0.114 > 128
    ? '--text:#141416;--muted:#63636a;--surface:#ffffff;--line:rgba(0,0,0,.18);--accent:#c8351b;--on-accent:#ffffff;color-scheme:light'
    : '--text:#ededed;--muted:#8a8a8a;--surface:#1c1c1c;--line:rgba(255,255,255,.14);--accent:#ff563c;--on-accent:#0a0a0a;color-scheme:dark';
}

/** `canvas`: the window's background, `#rgb` or `#rrggbb`. */
export function failurePage(opts: { locale: Locale; reason: string; canvas: string }): string {
  const t = TEXTS[opts.locale];
  const button = (action: StartFailureAction, primary = false): string =>
    `<button type="button" data-action="${action}"${primary ? ' class="primary" autofocus' : ''}>${t[action]}</button>`;
  return `<!doctype html>
<html lang="${opts.locale}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${t.title}</title>
<style>
:root{${palette(opts.canvas)}}
*{box-sizing:border-box}
body{margin:0;height:100vh;padding:28px;display:flex;flex-direction:column;gap:14px;background:${opts.canvas};color:var(--text);font:13px/1.5 -apple-system,system-ui,"Segoe UI",Roboto,sans-serif;user-select:none;cursor:default}
h1{margin:0;font-size:18px}
p{margin:0;color:var(--muted)}
#reason{padding:10px 12px;max-height:96px;overflow:auto;background:var(--surface);border:1px solid var(--line);border-radius:6px;color:var(--text);font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere;user-select:text;cursor:text}
#status{min-height:20px}
footer{margin-top:auto;display:flex;flex-wrap:wrap;gap:8px}
button{padding:8px 13px;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--text);font:inherit;font-weight:600;line-height:1.2;cursor:pointer}
button:hover:not(:disabled){border-color:var(--accent)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{opacity:.5;cursor:default}
.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.gap{flex:1}
</style>
</head>
<body>
<h1>${t.title}</h1>
<div id="reason">${escapeHtml(opts.reason)}</div>
<p>${t.text}</p>
<p id="status" role="status"></p>
<footer>${button('copy')}${button('open')}<span class="gap"></span>${button('close')}${button('retry', true)}</footer>
<script>
const line = document.getElementById('status');
for (const button of document.querySelectorAll('button')) {
  button.addEventListener('click', async () => {
    button.disabled = true;
    line.textContent = '';
    try {
      await window.startFailure(button.dataset.action);
      if (button.dataset.action === 'copy') line.textContent = ${JSON.stringify(t.copied)};
    } catch (e) {
      line.textContent = ${JSON.stringify(t.failed)} + e.message;
    }
    button.disabled = false;
  });
}
</script>
</body>
</html>`;
}
