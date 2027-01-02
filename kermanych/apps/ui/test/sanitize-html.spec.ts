// @vitest-environment jsdom
// jsdom, not the happy-dom of the other specs: it is the one DOMPurify supports.
// The output goes into v-html, so it is judged the way a browser would take it: parsed again and
// checked as a tree, never compared with the input as a string.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sanitizeJiraHtml } from '../src/lib/sanitize-html';

const ACTIVE_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'svg', 'math'];

function parse(html: string): DocumentFragment {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl.content;
}

/** Sanitizes, parses the result again, and fails on anything that could run or take over the page. */
function clean(raw: string): DocumentFragment {
  const out = parse(sanitizeJiraHtml(raw));
  for (const el of out.querySelectorAll('*')) {
    expect(ACTIVE_TAGS).not.toContain(el.localName);
    for (const attr of el.attributes) expect(attr.name).not.toMatch(/^on/i);
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('DOM clobbering', () => {
  const PAYLOAD = '<img src="x" onerror="alert(1)">';
  const SHADOWED = [
    'children', 'attributes', 'childNodes', 'tagName', 'nodeName', 'parentNode', 'removeAttribute', 'remove', 'replaceWith',
  ] as const;

  // In a browser a form's named controls shadow its own properties ([LegacyOverrideBuiltIns]).
  // jsdom does not implement that, so without this the vectors below are harmless here and the
  // tests pass on any sanitizer.
  beforeAll(() => {
    for (const name of SHADOWED) {
      let proto: object = HTMLElement.prototype;
      while (!Object.hasOwn(proto, name)) proto = Object.getPrototypeOf(proto);
      const builtin = Object.getOwnPropertyDescriptor(proto, name)!;
      Object.defineProperty(HTMLFormElement.prototype, name, {
        configurable: true,
        get(this: HTMLFormElement) {
          const controls = [...this.elements].filter((el) => el.getAttribute('name') === name);
          if (controls.length === 0) return builtin.get ? builtin.get.call(this) : builtin.value;
          return controls.length === 1 ? controls[0] : controls;
        },
      });
    }
  });

  afterAll(() => {
    for (const name of SHADOWED) Reflect.deleteProperty(HTMLFormElement.prototype, name);
  });

  it('strips the handler behind two inputs named «children»', () => {
    clean(`<form><input name="children"><input name="children">${PAYLOAD}</form>`);
  });

  it('survives one input named «children»', () => {
    clean(`<form><input name="children">${PAYLOAD}</form>`);
  });

  it.each(SHADOWED)('strips the handler when «%s» is clobbered', (name) => {
    const input = `<input name="${name}">`;
    clean(`<form onclick="alert(1)">${input}${PAYLOAD}</form>`);
    clean(`<form onclick="alert(1)">${input}${input}${PAYLOAD}</form>`);
    clean(`<form onclick="alert(1)"><div>${PAYLOAD}</div>${input}</form>`);
  });
});

describe('markup that changes meaning when parsed twice', () => {
  it.each([
    '<svg><style><img src=x onerror=alert(1)></style></svg>',
    '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
  ])('%s', (raw) => {
    clean(raw);
  });
});

describe('policy', () => {
  it('drops active elements together with their content', () => {
    for (const tag of ['script', 'style', 'iframe', 'object', 'embed']) {
      const out = clean(`<p>a</p><${tag}>payload</${tag}><p>b</p>`);
      expect(out.querySelectorAll('p')[0]?.textContent, tag).toBe('a');
      // <embed> is void: the parser itself puts the text beside it, not inside.
      if (tag !== 'embed') expect(out.textContent, tag).not.toContain('payload');
    }
  });

  it('keeps the text of an element it does not know', () => {
    expect(sanitizeJiraHtml('<font>text</font>')).toBe('text');
    expect(clean('<form><p>kept</p><button>go</button></form>').querySelector('p')?.textContent).toBe('kept');
  });

  it.each(['video', 'audio', 'noscript'])('keeps the fallback of <%s>, sanitized', (tag) => {
    const out = clean(`<${tag}><a href="https://a.b/f">file</a><img src="x" onerror="alert(1)"></${tag}>`);
    expect(out.querySelector(tag)).toBeNull();
    expect(out.querySelector('a')?.getAttribute('href')).toBe('https://a.b/f');
    expect(out.textContent).toBe('file');
  });

  it.each(['title', 'xmp', 'noembed', 'noframes'])('leaves no markup from the raw text of <%s>', (tag) => {
    expect(clean(`<p>a</p><${tag}><img src="x" onerror="alert(1)"></${tag}>`).querySelector('img')).toBeNull();
  });

  it('drops svg and math together with their content', () => {
    expect(sanitizeJiraHtml('<svg><text>a</text></svg><math><mi>b</mi></math>')).toBe('');
  });

  it('returns an empty string for an empty string', () => {
    expect(sanitizeJiraHtml('')).toBe('');
  });

  it('drops every attribute outside the list', () => {
    const p = clean('<p style="color:red" class="x" id="y" name="z" aria-label="l" data-foo="1" onclick="alert(1)">t</p>').querySelector('p');
    expect(p?.attributes.length).toBe(0);
  });

  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' java\tscript:alert(1)', 'data:text/html,x', '//evil.example/', 'mailto:a@b.c', 'page'])(
    'drops the address %j',
    (url) => {
      const out = clean(`<a href="${url}">x</a><img src="${url}" alt="i">`);
      const a = out.querySelector('a');
      expect(a?.textContent).toBe('x');
      expect(a?.attributes.length).toBe(0);
      expect(out.querySelector('img')?.hasAttribute('src')).toBe(false);
      expect(out.querySelector('img')?.getAttribute('alt')).toBe('i');
    },
  );

  it('drops a data: image', () => {
    const img = clean('<img src="data:image/svg+xml,%3Csvg%20onload=alert(1)%3E">').querySelector('img');
    expect(img?.hasAttribute('src')).toBe(false);
  });

  it.each(['https://a.b', 'http://a.b/c?d=1&amp;e=2', '/browse/KEY-1'])('keeps the address %s and opens it outside the app', (url) => {
    const out = clean(`<a href="${url}" target="_self" rel="opener" title="t">x</a><img src="${url}">`);
    const a = out.querySelector('a');
    const expected = url.replace('&amp;', '&');
    expect(a?.getAttribute('href')).toBe(expected);
    expect(a?.getAttribute('target')).toBe('_blank');
    expect(a?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a?.getAttribute('title')).toBe('t');
    expect(out.querySelector('img')?.getAttribute('src')).toBe(expected);
  });
});

describe('ordinary ticket content', () => {
  it('keeps a Plane checklist', () => {
    const out = clean('<ul data-type="taskList"><li data-checked="true">x</li><li data-checked="false">y</li></ul>');
    expect(out.querySelector('ul')?.getAttribute('data-type')).toBe('taskList');
    expect([...out.querySelectorAll('li')].map((li) => [li.getAttribute('data-checked'), li.textContent])).toEqual([
      ['true', 'x'],
      ['false', 'y'],
    ]);
  });

  it('keeps text formatting', () => {
    const html =
      '<h1>T</h1><h3>S</h3><p>a <strong>b</strong> <em>c</em><br>d</p><blockquote>q</blockquote><hr><ol><li>1</li></ol>' +
      '<pre><code>if (a &lt; b) {\n  x = "&lt;div onclick=1&gt;";\n}</code></pre>';
    expect(parse(sanitizeJiraHtml(html)).isEqualNode(parse(html))).toBe(true);
  });

  it('keeps a table with spans', () => {
    const html =
      '<table><thead><tr><th colspan="2">h</th></tr></thead><tbody><tr><td rowspan="2">a</td><td>b</td></tr><tr><td>c</td></tr></tbody></table>';
    expect(parse(sanitizeJiraHtml(html)).isEqualNode(parse(html))).toBe(true);
  });

  it('keeps the size and the text of an image', () => {
    const img = clean('<img src="https://a.b/i.png" alt="a" title="t" width="10" height="20">').querySelector('img');
    expect(img?.getAttributeNames().sort()).toEqual(['alt', 'height', 'src', 'title', 'width']);
  });
});

it('returns escaped text when DOMPurify cannot work here', async () => {
  vi.resetModules();
  // Imported here, not at the top: the module keeps the instance it made on the first call, and
  // this case needs a copy that has not made one yet.
  const fresh = await import('../src/lib/sanitize-html');
  vi.stubGlobal('window', {});
  const out = fresh.sanitizeJiraHtml(`<img src="x" onerror='alert(1)'> & text`);
  vi.unstubAllGlobals();
  const parsed = parse(out);
  expect(parsed.querySelectorAll('*').length).toBe(0);
  expect(parsed.textContent).toBe(`<img src="x" onerror='alert(1)'> & text`);
});
