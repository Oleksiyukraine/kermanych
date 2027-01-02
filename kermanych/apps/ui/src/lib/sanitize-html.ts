// apps/ui/src/lib/sanitize-html.ts
// Allowlist sanitizer for the HTML a tracker renders (Jira descriptions and comment bodies,
// Plane's editor HTML) before it meets v-html. The mirror stores what the tracker said, and any
// workspace member can write it; TRUST is decided here, on display, so a malicious or merely
// exotic fragment degrades to its text rather than executing.
//
// DOMPurify does the walk, this file only holds the policy. A hand-written walk reads `children`
// and `attributes` off the elements, and inside a <form> an `<input name="children">` replaces
// the form's own property, so such a walk never sees the real children (DOM clobbering). The
// result is also parsed a second time by v-html, where <svg> and <math> can turn inert text into
// markup. DOMPurify covers both.

import createDOMPurify, { type Config, type DOMPurify } from 'dompurify';

const POLICY: Config = {
  ALLOWED_TAGS: [
    'p', 'br', 'div', 'span',
    'b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'pre',
    'ul', 'ol', 'li',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'hr',
    'table', 'thead', 'tbody', 'tr', 'th', 'td',
    'a', 'img',
  ],
  // Anything else — style, class, on*, other data-* — is dropped. The two data attributes are
  // Plane's task list (`<ul data-type="taskList">` of `<li data-checked="true|false">`): inert
  // strings the dialog's CSS draws the box from, so a checklist keeps its ticks instead of
  // reading as a plain bullet list.
  ALLOWED_ATTR: ['href', 'title', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan', 'data-type', 'data-checked'],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  // An unknown tag is unwrapped: `<font>text</font>` keeps its text, `<video>` its fallback link.
  // Only these go together with their content: the payload of an active element, svg and math,
  // whose content changes meaning when parsed again as HTML, and selectedcontent, the browser's
  // copy of an <option>. This replaces DOMPurify's default list, which also drops video, audio,
  // noscript, title and others.
  FORBID_CONTENTS: ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'selectedcontent'],
};

// http(s) and site-relative only: `javascript:`, `data:` and friends are how an href
// executes. Jira's own hrefs are absolute https or /-relative.
function safeUrl(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return v.startsWith('https://') || v.startsWith('http://') || (v.startsWith('/') && !v.startsWith('//'));
}

// Our own instance, so the hooks do not reach another copy of DOMPurify in the app; made on the
// first call, because importing this module must not need a `window`.
let instance: DOMPurify | undefined;

function purifier(): DOMPurify {
  if (instance) return instance;
  const purify = createDOMPurify(window);
  // An unsupported environment gets a stub that has no addHook.
  if (purify.isSupported) {
    purify.addHook('uponSanitizeAttribute', (_el, attr) => {
      if ((attr.attrName === 'href' || attr.attrName === 'src') && !safeUrl(attr.attrValue)) attr.keepAttr = false;
    });
    // External links must not inherit the app's browsing context.
    purify.addHook('afterSanitizeAttributes', (el) => {
      if (el.nodeName === 'A' && el.getAttribute('href')) {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }
  instance = purify;
  return purify;
}

export function sanitizeJiraHtml(raw: string): string {
  if (!raw) return '';
  const purify = purifier();
  // Unsupported, `sanitize` returns its input untouched: show the source as text instead.
  if (!purify.isSupported) return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return purify.sanitize(raw, POLICY);
}
