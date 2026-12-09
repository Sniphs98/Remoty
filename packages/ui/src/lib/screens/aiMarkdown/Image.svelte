<script lang="ts">
  // An image in an AI answer is not loaded (no requests to addresses an answer names);
  // its alt text is shown instead, linked when the address is a web one.
  import { safeHref } from '../aiMarkdown';

  let { src, alt = '' }: { src?: string; alt?: string } = $props();
  let target = $derived(safeHref(src));
</script>

<span class="text-muted">[{alt || 'image'}{#if target}: {target}{/if}]</span>
