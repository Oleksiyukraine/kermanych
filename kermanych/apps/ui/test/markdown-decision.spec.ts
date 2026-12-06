import { describe, expect, it } from 'vitest';
import { renderDecisionInline, renderDecisionText } from '../src/lib/markdown';

// «Анкета рішень» (docs/specs/2026-12-05-decision-form-layout.md, decision 5): an agent's question
// and option descriptions as Markdown — what becomes markup in the form, and what must not.

describe('the text of an «Анкета рішень»', () => {
  it('shows backticks as code and keeps paragraphs and lists', () => {
    const html = renderDecisionText('Статус живе в `Live`.\n\nДва способи:\n- колонка `turn_open_at`;\n- файл omp.');
    expect(html).toContain('<code>Live</code>');
    expect(html).toContain('<li>колонка <code>turn_open_at</code>;</li>');
    expect(html.match(/<p>/g)).toHaveLength(2);
  });

  it('renders an option description inline, with no paragraph around it', () => {
    expect(renderDecisionInline('Колонка `turn_open_at`, **точно**.')).toBe('Колонка <code>turn_open_at</code>, <strong>точно</strong>.');
  });

  it('links an explicit web address, in a new window', () => {
    const html = renderDecisionInline('Ціна: https://aws.amazon.com/cloudwatch/pricing/ і [тарифи](https://example.com/p).');
    expect(html).toContain('<a href="https://aws.amazon.com/cloudwatch/pricing/" target="_blank" rel="noopener noreferrer">');
    expect(html).toContain('<a href="https://example.com/p" target="_blank" rel="noopener noreferrer">тарифи</a>');
  });

  it('does not take a file name for a web address', () => {
    expect(renderDecisionInline('Лише deploy.sh і tracking-plan.md, пошта a@b.co.')).toBe('Лише deploy.sh і tracking-plan.md, пошта a@b.co.');
  });

  it('leaves a link that would navigate the app as text', () => {
    for (const target of ['docs/specs/x.md', '/etc/passwd', 'file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.co']) {
      expect(renderDecisionInline(`[spec](${target})`), target).not.toContain('<a');
    }
  });

  it('shows raw HTML and images as text, never as markup', () => {
    const html = renderDecisionText('<img src=x onerror=alert(1)> і ![схема](https://example.com/a.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
