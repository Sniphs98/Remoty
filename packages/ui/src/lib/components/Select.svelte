<script lang="ts" module>
  export interface SelectOption {
    value: string;
    label: string;
    disabled?: boolean;
  }
</script>

<script lang="ts">
  // The app's dropdown: shadcn-svelte's Select (bits-ui, in ./ui/select), never the
  // platform's own popup, so the open list looks the same on every OS and matches the
  // context menus. `class` styles the closed field (the same classes as an input
  // beside it); the list is drawn by ./ui/select.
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
    title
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
    {selected?.label ?? placeholder}
  </S.Trigger>
  <S.Content class={contentClass}>
    {#each options as option (option.value)}
      <S.Item value={option.value} label={option.label} disabled={option.disabled} />
    {/each}
  </S.Content>
</S.Root>
