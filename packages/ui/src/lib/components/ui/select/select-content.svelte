<script lang="ts">
  import { Select as SelectPrimitive } from 'bits-ui';

  let {
    ref = $bindable(null),
    class: className = '',
    sideOffset = 4,
    children,
    ...rest
  }: SelectPrimitive.ContentProps = $props();
</script>

<SelectPrimitive.Portal>
  <SelectPrimitive.Content
    bind:ref
    {sideOffset}
    class="z-[60] max-h-[min(20rem,var(--bits-select-content-available-height))] min-w-[var(--bits-select-anchor-width)] overflow-y-auto rounded-lg border border-default bg-surface-raised py-1 text-fg shadow-soft outline-none {className}"
    {...rest}
  >
    <SelectPrimitive.Viewport>
      {@render children?.()}
    </SelectPrimitive.Viewport>
  </SelectPrimitive.Content>
</SelectPrimitive.Portal>
