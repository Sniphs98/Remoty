// The AI's answers as Markdown (docs/concepts/ai-integration.md), parsed with mdsvex's
// runtime parser and drawn by `AiMarkdown.svelte` with @mdsvex/render. That parser reads
// "Markdown with Svelte in it": raw HTML becomes real elements, `{x}` a Svelte expression,
// `---` at the top frontmatter, `:::name` a directive. None of that may come from an AI
// answer: HTML could inject markup into the app, and `{x}`/`${HOME}` would simply vanish
// from shell answers. So every such node is turned back into text with a backslash escape
// before its first character, and the answer parsed again, until none is left. What stays
// is plain Markdown, drawn as elements — never as an HTML string.

import { NodeBuffer, parse_markdown_svelte } from '@mdsvex/parse';

const NONE = 0xffffffff;

/** Node kinds of @mdsvex/parse (its NodeKind is a const enum, not importable at runtime). */
export const KIND = {
  root: 0,
  html: 2,
  mustache: 4,
  code_fence: 5,
  line_break: 6,
  html_comment: 26,
  svelte_tag: 27,
  svelte_block: 28,
  svelte_branch: 29,
  directive_inline: 30,
  directive_leaf: 31,
  directive_container: 32,
  frontmatter: 33,
  import_statement: 34
} as const;

/** Kinds that only exist because the source is read as Svelte or HTML. */
const UNSAFE = new Set<number>([
  KIND.html,
  KIND.mustache,
  KIND.html_comment,
  KIND.svelte_tag,
  KIND.svelte_block,
  KIND.svelte_branch,
  KIND.directive_inline,
  KIND.directive_leaf,
  KIND.directive_container,
  KIND.frontmatter,
  KIND.import_statement
]);

/** Enough for any answer; each pass escapes every unsafe node it finds. */
const MAX_PASSES = 32;

export type AiMarkdown = {
  nodes: NodeBuffer;
  source: string;
  /** The root's children to draw, line breaks left out. */
  blocks: number[];
  /** Set when the answer couldn't be made safe: it is shown as this plain text instead. */
  plain?: string;
};

function children(nodes: NodeBuffer, parent: number): number[] {
  const out: number[] = [];
  let child = nodes.first_child_at(parent);
  while (child !== NONE) {
    out.push(child);
    const next = nodes.next_at(child);
    child = next !== NONE && nodes.parent_at(next) === parent ? next : NONE;
  }
  return out;
}

/** Start offsets of the outermost unsafe nodes, in source order. */
function unsafeStarts(nodes: NodeBuffer, source: string): number[] {
  const starts: number[] = [];
  const visit = (idx: number): void => {
    for (const child of children(nodes, idx)) {
      const kind = nodes.kind_at(child);
      if (UNSAFE.has(kind)) {
        const at = nodes.start_at(child);
        // A node the parser made up (no source char of its own) can't be escaped.
        if (at >= 0 && at < source.length) starts.push(at);
        continue;
      }
      // Code is text already; nothing inside it is read as HTML or Svelte.
      if (kind !== KIND.code_fence) visit(child);
    }
  };
  visit(0);
  return starts;
}

/** Parse an AI answer into plain Markdown nodes; nothing in it is read as HTML or Svelte. */
export function parseAiMarkdown(text: string): AiMarkdown {
  let input = text;
  for (let pass = 0; ; pass++) {
    const { nodes, source } = parse_markdown_svelte(input);
    const starts = unsafeStarts(nodes, source);
    if (starts.length === 0 || pass === MAX_PASSES) {
      // Should never happen; if it does, the answer is shown as plain text.
      if (starts.length !== 0) return { nodes, source, blocks: [], plain: text };
      return { nodes, source, blocks: children(nodes, 0).filter((i) => nodes.kind_at(i) !== KIND.line_break) };
    }
    let out = '';
    let from = 0;
    for (const at of starts) {
      out += source.slice(from, at) + '\\';
      from = at;
    }
    input = out + source.slice(from);
  }
}

/** A link target that may leave the app: web pages and mail only. */
export function safeHref(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  try {
    const url = new URL(href.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' ? url.href : null;
  } catch {
    return null;
  }
}
