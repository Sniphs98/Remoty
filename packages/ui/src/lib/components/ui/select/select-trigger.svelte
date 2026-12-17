<script lang="ts">
  import { Select as SelectPrimitive } from 'bits-ui';

  let {
    ref = $bindable(null),
    class: className = '',
    children,
    ...rest
  }: SelectPrimitive.TriggerProps = $props();
</script>

<SelectPrimitive.Trigger
  bind:ref
  class="flex items-center justify-between gap-2 text-left data-[placeholder]:text-faint disabled:cursor-not-allowed disabled:opacity-50 {className}"
  {...rest}
>
  <span class="min-w-0 flex-1 truncate">{@render children?.()}</span>
  <svg
    class="h-3 w-3 shrink-0 text-faint"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M3 4.5 6 7.5 9 4.5" />
  </svg>
</SelectPrimitive.Trigger>
