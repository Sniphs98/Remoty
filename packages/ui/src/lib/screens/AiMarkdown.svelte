<script lang="ts">
  // An AI answer drawn as Markdown with @mdsvex/render: lists, headings, tables, links,
  // bold and code. The text goes through parseAiMarkdown first, so no HTML or Svelte in an
  // answer ever reaches the page, and links, images and code blocks are drawn by our own
  // components (aiMarkdown/). Re-parsed on every streamed chunk; answers are short enough.
  import Node from '@mdsvex/render/Node.svelte';
  import { parseAiMarkdown } from './aiMarkdown';
  import Pre from './aiMarkdown/Pre.svelte';
  import Link from './aiMarkdown/Link.svelte';
  import Image from './aiMarkdown/Image.svelte';

  let { text }: { text: string } = $props();

  const components = { pre: Pre, a: Link, img: Image };

  let md = $derived(parseAiMarkdown(text));
</script>

{#if md.plain !== undefined}
  <div class="whitespace-pre-wrap">{md.plain}</div>
{:else}
  <div class="ai-md">
    {#each md.blocks as idx (idx)}
      <Node buf={md.nodes} {idx} source={md.source} {components} highlight={false} math={false} />
    {/each}
  </div>
{/if}

<style>
  .ai-md :global(:where(p, ul, ol, blockquote, table, h1, h2, h3, h4, h5, h6, hr)) {
    margin: 0.4rem 0;
  }
  .ai-md > :global(:first-child) {
    margin-top: 0;
  }
  .ai-md > :global(:last-child) {
    margin-bottom: 0;
  }
  .ai-md :global(:where(h1, h2, h3, h4, h5, h6)) {
    font-weight: 600;
  }
  .ai-md :global(h1) {
    font-size: 1rem;
  }
  .ai-md :global(:where(ul, ol)) {
    padding-left: 1.25rem;
  }
  .ai-md :global(ul) {
    list-style: disc;
  }
  .ai-md :global(ol) {
    list-style: decimal;
  }
  .ai-md :global(li + li) {
    margin-top: 0.15rem;
  }
  .ai-md :global(strong) {
    font-weight: 600;
  }
  .ai-md :global(em) {
    font-style: italic;
  }
  .ai-md :global(:not(pre) > code) {
    border-radius: 0.25rem;
    background: var(--surface-well);
    padding: 0.05rem 0.25rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
  }
  .ai-md :global(blockquote) {
    border-left: 2px solid var(--border-strong);
    color: var(--text-muted);
    padding-left: 0.6rem;
  }
  .ai-md :global(table) {
    display: block;
    overflow-x: auto;
    border-collapse: collapse;
    font-size: 0.75rem;
  }
  .ai-md :global(:where(th, td)) {
    border: 1px solid var(--border);
    padding: 0.15rem 0.4rem;
    text-align: left;
  }
  .ai-md :global(hr) {
    border-color: var(--border);
  }
</style>
