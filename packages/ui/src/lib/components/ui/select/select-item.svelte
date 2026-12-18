<script lang="ts">
  import { Select as SelectPrimitive } from 'bits-ui';
  import { Icon } from '$lib/theme';

  let { ref = $bindable(null), class: className = '', value, label, children: child, ...rest }: SelectPrimitive.ItemProps = $props();
</script>

<SelectPrimitive.Item
  bind:ref
  {value}
  {label}
  class="relative flex w-full cursor-default select-none items-center gap-2 py-1.5 pl-3 pr-8 text-left text-sm text-fg outline-none data-[highlighted]:bg-surface-inset data-[disabled]:pointer-events-none data-[disabled]:opacity-40 {className}"
  {...rest}
>
  {#snippet children({ selected, highlighted })}
    <span class="min-w-0 flex-1 truncate">
      {#if child}{@render child({ selected, highlighted })}{:else}{label ?? value}{/if}
    </span>
    {#if selected}
      <span class="absolute right-2.5 inline-flex text-muted"><Icon name="check" size={13} /></span>
    {/if}
  {/snippet}
</SelectPrimitive.Item>
