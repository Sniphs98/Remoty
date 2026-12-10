<script lang="ts">
  // A fenced code block in an AI answer, with a copy button as before.
  import CopyButton from '$lib/components/CopyButton.svelte';

  let { code = '', lang }: { code?: string; lang?: string } = $props();
  let text = $derived(code.replace(/\n$/, ''));
</script>

<div class="group/block relative my-1.5">
  <pre
    class="overflow-x-auto whitespace-pre rounded-lg bg-surface-well py-2 pl-2.5 pr-9 font-mono text-xs"
    data-lang={lang}>{text}</pre>
  <CopyButton {text} label="Copy code" class="absolute right-1 top-1 opacity-0 group-hover/block:opacity-100" />
</div>
