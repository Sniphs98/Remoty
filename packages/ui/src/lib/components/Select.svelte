<script lang="ts" module>
  export interface SelectOption {
    value: string;
    label: string;
    disabled?: boolean;
    /** A second, quieter line under the label in the open list. */
    description?: string;
  }
</script>

<script lang="ts">
  // The app's dropdown: shadcn-svelte's Select (bits-ui, in ./ui/select), never the
  // platform's own popup, so the open list looks the same on every OS and matches the
  // context menus. `class` styles the closed field (the same classes as an input
  // beside it); the list is drawn by ./ui/select.
  import type { Snippet } from 'svelte';
  import * as S from './ui/select';

  let {
    value = $bindable(),
    options,
    onValueChange,
    placeholder = '',
    disabled = false,
    class: className = '',
    contentClass = '',
    'aria-label': ariaLabel,
    id,
    title,
    leading,
    align = 'start'
  }: {
    value: string;
    options: SelectOption[];
    onValueChange?: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
    class?: string;
    contentClass?: string;
    'aria-label'?: string;
    id?: string;
    title?: string;
    /** Drawn before the chosen label in the closed field (an icon, for a chip). */
    leading?: Snippet;
    align?: 'start' | 'end';
  } = $props();

  const selected = $derived(options.find((o) => o.value === value));
</script>

<S.Root
  type="single"
  bind:value
  onValueChange={(v) => onValueChange?.(v)}
  {disabled}
  items={options}
>
  <!-- `data-value` carries the chosen value, as a native select's `value` did. -->
  <S.Trigger class={className} aria-label={ariaLabel} {id} {title} data-value={value}>
    {#if leading}<span class="inline-flex items-center gap-1.5">{@render leading()}{selected?.label ?? placeholder}</span>{:else}{selected?.label ?? placeholder}{/if}
  </S.Trigger>
  <S.Content class={contentClass} {align}>
    {#each options as option (option.value)}
      {#if option.description}
        <S.Item value={option.value} label={option.label} disabled={option.disabled}>
          <span class="block truncate">{option.label}</span>
          <span class="block whitespace-normal text-xs text-muted">{option.description}</span>
        </S.Item>
      {:else}
        <S.Item value={option.value} label={option.label} disabled={option.disabled} />
      {/if}
    {/each}
  </S.Content>
</S.Root>
