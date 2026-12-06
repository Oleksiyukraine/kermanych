import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/common';

// One shared renderer for assistant prose and expanded reasoning.
// html:false escapes any raw HTML in the source, so the rendered output is a
// controlled tag set and is safe to inject via v-html. linkify autolinks bare
// URLs; breaks:true keeps single newlines as line breaks (chat reads better).
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
});

export function renderMarkdown(src: string): string {
  return md.render(src ?? '');
}

// Release notes (CHANGELOG.md sections, «What's new»): read the way GitHub shows them on the
// release page — breaks:false, so a list item wrapped over two source lines stays one line.
// html:false like every renderer here.
const notesMd = new MarkdownIt({ html: false, linkify: true, breaks: false, typographer: false });

export function renderReleaseNotes(src: string): string {
  return notesMd.render(src);
}

// «Анкета рішень» (docs/specs/2026-12-05-decision-form-layout.md, decision 5): an agent's
// `question` and option `description` read like its prose in the log, with three differences.
// Only an explicit http(s) URL becomes a link: the log renderer's fuzzy match turns `deploy.sh`
// into `http://deploy.sh`, and a relative link would need the log's file handling
// (lib/log-links.ts) or it navigates the app. A link opens outside the app (`_blank`: the
// default browser in Electron, a new tab on the web). Images are off: the form is a control,
// not a page.
const decisionMd = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false }).disable('image');
decisionMd.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
decisionMd.validateLink = (url) => /^https?:\/\//i.test(url);
decisionMd.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  tokens[idx]!.attrSet('target', '_blank');
  tokens[idx]!.attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, idx, options);
};

/** The `question` of an «Анкета рішень»: paragraphs, lists, code. */
export function renderDecisionText(src: string): string {
  return decisionMd.render(src);
}

/** An option's `description`: one inline run, no paragraph around it. */
export function renderDecisionInline(src: string): string {
  return decisionMd.renderInline(src);
}

// Resolve a relative link/image target against `dir` (the current file's folder, relative to
// the doc-folder root). Returns a folder-relative POSIX path, or null when the target is
// absolute, external, a bare anchor, or escapes above the folder root — those are left for
// the browser to handle (or dropped) rather than turned into a docs reference.
export function resolveRel(dir: string, rel: string): string | null {
  const t = rel.trim();
  if (!t || t.startsWith('#') || t.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('//')) return null;
  const clean = t.split(/[?#]/, 1)[0]!;
  const parts = (dir ? dir.split('/') : []).filter((s) => s && s !== '.');
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null; // escaped above the folder root
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/') || null;
}

// Files the docs preview renders through renderDoc; every other file opens as an inline image
// (isDocImagePath) or in the KFileView code viewer.
export const DOC_MARKUP_RE = /\.(?:md|mdx|mdc|markdown|rst|adoc|asciidoc)$/i;

// GitHub-faithful renderer for repository documentation. Distinct instance from the chat
// renderMarkdown: breaks:false (a single newline is not a <br>), fenced code highlighted, and
// relative image/link targets rewritten to data-* attributes the docs screen resolves against
// the authed raw endpoint (images) or in-app tree navigation (links to any file in the folder:
// a doc, an SVG diagram, a config sample). html:false is kept,
// so embedded raw HTML stays escaped and v-html output is a controlled tag set.
const docMd: MarkdownIt = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false,
  highlight(str: string, lang: string): string {
    try {
      const out = lang && hljs.getLanguage(lang)
        ? hljs.highlight(str, { language: lang }).value
        : hljs.highlightAuto(str).value;
      return `<pre class="hljs"><code>${out}</code></pre>`;
    } catch {
      return '';
    }
  },
});

type DocBase = { folder: string; dir: string };

function attr(folder: string, path: string): string {
  return ` data-doc-folder="${docMd.utils.escapeHtml(folder)}" data-doc-path="${docMd.utils.escapeHtml(path)}"`;
}

// markdown-it types `env` as `any`; narrow it to the doc base rather than trust a shape.
function docBase(env: unknown): DocBase {
  if (env && typeof env === 'object' && 'base' in env) {
    const b = env.base;
    if (b && typeof b === 'object' && 'folder' in b && 'dir' in b
      && typeof b.folder === 'string' && typeof b.dir === 'string') {
      return { folder: b.folder, dir: b.dir };
    }
  }
  return { folder: '', dir: '' };
}

// Rules are installed once at module load; the per-render base (folder + current dir) is
// threaded through markdown-it's `env` so renderDoc holds no per-call closure state.
docMd.renderer.rules.image = (tokens, idx, _options, env) => {
  const base = docBase(env);
  const token = tokens[idx]!;
  const src0 = token.attrGet('src') ?? '';
  const alt = docMd.utils.escapeHtml(token.content);
  const rel = resolveRel(base.dir, src0);
  if (rel) return `<img${attr(base.folder, rel)} alt="${alt}">`;
  // External/absolute image: keep its src (still html:false-escaped by markdown-it).
  return `<img src="${docMd.utils.escapeHtml(src0)}" alt="${alt}">`;
};

docMd.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const base = docBase(env);
  const token = tokens[idx]!;
  const href = token.attrGet('href') ?? '';
  const rel = resolveRel(base.dir, href);
  // A trailing slash names a directory, which the preview cannot open.
  if (rel && !href.split(/[?#]/, 1)[0]!.endsWith('/')) {
    return `<a href="#"${attr(base.folder, rel)}>`;
  }
  // External links open in a new tab; anchors pass through.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) { token.attrSet('target', '_blank'); token.attrSet('rel', 'noopener noreferrer'); }
  return self.renderToken(tokens, idx, options);
};

export function renderDoc(src: string, base: { folder: string; dir: string }): string {
  return docMd.render(src ?? '', { base });
}
