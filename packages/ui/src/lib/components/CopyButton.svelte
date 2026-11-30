<script lang="ts">
  // A small icon button that puts `text` on the clipboard and shows a check for a moment.
  // Callers decide when it shows (e.g. only on hover); it stays visible while focused.
  import { Icon } from '$lib/theme';

  let {
    text,
    label = 'Copy',
    class: extra = ''
  }: { text: string; label?: string; class?: string } = $props();

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    copied = true;
    clearTimeout(timer);
    timer = setTimeout(() => (copied = false), 1500);
  }
</script>

<button
  type="button"
  class="grid h-6 w-6 place-items-center rounded-md text-muted transition hover:bg-surface-well hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus {extra}"
  title={copied ? 'Copied' : label}
  aria-label={copied ? 'Copied' : label}
  onclick={() => void copy()}
>
  {#if copied}<span class="text-status-ok"><Icon name="check" size={13} /></span>{:else}<Icon name="copy" size={13} />{/if}
</button>
