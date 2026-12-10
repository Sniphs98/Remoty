import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import AiMarkdown from './AiMarkdown.svelte';
import { KIND, parseAiMarkdown, safeHref } from './aiMarkdown';

const NONE = 0xffffffff;

function kinds(text: string): number[] {
  const { nodes } = parseAiMarkdown(text);
  const out: number[] = [];
  const visit = (idx: number): void => {
    out.push(nodes.kind_at(idx));
    let child = nodes.first_child_at(idx);
    while (child !== NONE) {
      visit(child);
      const next = nodes.next_at(child);
      child = next !== NONE && nodes.parent_at(next) === idx ? next : NONE;
    }
  };
  visit(0);
  return out;
}

/** The rendered HTML without Svelte's hydration markers. */
const html = (text: string): string => render(AiMarkdown, { props: { text } }).body.replace(/<!--.*?-->/g, '');

describe('parseAiMarkdown', () => {
  it.each([
    ['html', 'Then <img src=x onerror="alert(1)"> and <script>alert(1)</script>.'],
    ['a comment', 'a <!-- hidden --> b'],
    ['svelte expressions', 'Use ${HOME} or {foo}, {#if x}y{/if}, {@html "<b>"}.'],
    ['frontmatter', '---\ntitle: x\n---\nhello'],
    ['directives', ':::warn\nhi\n:::\n\nand :x[y]'],
    ['an import', 'import X from "y"\n\ntext'],
    ['nested html', '- <div><span>{x}</span></div>\n> <b>bold</b>']
  ])('leaves no %s in the tree', (_, text) => {
    const found = kinds(text);
    for (const k of [KIND.html, KIND.mustache, KIND.html_comment, KIND.svelte_tag, KIND.svelte_block, KIND.svelte_branch])
      expect(found).not.toContain(k);
    for (const k of [KIND.directive_inline, KIND.directive_leaf, KIND.directive_container, KIND.frontmatter, KIND.import_statement])
      expect(found).not.toContain(k);
  });

  it('keeps code fences and spans as they are', () => {
    const md = parseAiMarkdown('Run `ls <dir> {a}`:\n\n```bash\necho ${HOME} <b>\n```');
    expect(md.source).toBe('Run `ls <dir> {a}`:\n\n```bash\necho ${HOME} <b>\n```');
  });

  it('parses an answer that is still streaming', () => {
    expect(parseAiMarkdown('Try:\n\n```bash\nsudo systemctl rest').blocks.length).toBeGreaterThan(0);
  });
});

describe('AiMarkdown', () => {
  it('draws plain Markdown as elements', () => {
    const out = html('# Fix\n\n- **one**\n- `two`\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(out).toContain('<h1');
    expect(out).toContain('<strong');
    expect(out).toContain('<code');
    expect(out).toContain('<table');
  });

  it('shows HTML and Svelte syntax as text, never as markup', () => {
    const out = html('<img src=x onerror="alert(1)"> <script>alert(1)</script> ${HOME} {foo} <!-- c -->');
    expect(out).not.toMatch(/<img|<script|<[a-z][^>]*\sonerror=/);
    expect(out).toContain('&lt;img src=x onerror="alert(1)">');
    expect(out).toContain('&lt;script>alert(1)&lt;/script>');
    expect(out).toContain('${HOME}');
    expect(out).toContain('{foo}');
    expect(out).toContain('&lt;!-- c -->');
  });

  it('shows ${VAR} in prose, the way shell answers write it', () => {
    expect(html('Set ${PATH} and run find . -exec rm {} \\;')).toContain('Set ${PATH} and run find . -exec rm {} ;');
  });

  it('draws code blocks with their text and a copy button', () => {
    const out = html('```bash\necho "<b>" ${HOME}\n```');
    expect(out).toContain('echo "&lt;b>" ${HOME}');
    expect(out).toContain('Copy code');
  });

  it('links only web and mail addresses', () => {
    expect(html('[docs](https://example.com/a)')).toContain('href="https://example.com/a"');
    const bad = html('[x](javascript:alert(1)) [y](file:///etc/passwd)');
    expect(bad).not.toContain('href');
    expect(bad).toContain('x');
  });

  it('never loads an image', () => {
    const out = html('![chart](https://example.com/c.png)');
    expect(out).not.toContain('<img');
    expect(out).toContain('[chart: https://example.com/c.png]');
  });

  it('adds no attributes from the text', () => {
    const out = html('# Title {onclick="alert(1)"}\n\n[a](https://example.com){onclick="alert(1)"}');
    expect(out).not.toMatch(/<[a-z][^>]*\sonclick=/);
    expect(out).toContain('{onclick="alert(1)"}');
  });
});

describe('safeHref', () => {
  it.each([
    ['https://example.com', 'https://example.com/'],
    ['http://a.b/c', 'http://a.b/c'],
    ['mailto:x@y.z', 'mailto:x@y.z'],
    ['javascript:alert(1)', null],
    [' JavaScript:alert(1)', null],
    ['file:///etc', null],
    ['/relative', null],
    [undefined, null]
  ])('%s', (href, expected) => expect(safeHref(href)).toBe(expected));
});
