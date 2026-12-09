<script lang="ts">
  // A link in an AI answer. A click must never navigate the app's own window: web and
  // mail links open in the default browser, anything else (javascript:, file:, relative)
  // is shown as its text only.
  import type { Snippet } from 'svelte';
  import { openExternal } from '$lib/ipc/openExternal';
  import { lastError } from '$lib/stores/notifications';
  import { safeHref } from '../aiMarkdown';

  let { href, children }: { href?: string; children?: Snippet } = $props();
  let target = $derived(safeHref(href));

  function open(event: MouseEvent): void {
    event.preventDefault();
    if (!target) return;
    openExternal(target).catch((e) => lastError.set(String(e)));
  }
</script>

{#if target}
  <a href={target} title={target} class="text-[var(--accent)] underline underline-offset-2" onclick={open}>{@render children?.()}</a>
{:else}
  <span>{@render children?.()}</span>
{/if}
