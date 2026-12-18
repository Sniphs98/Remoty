// shadcn-svelte's Select, on bits-ui: a themed dropdown instead of the platform's
// own popup list. Styled with the app's tokens (Tailwind 3), so it matches the
// context menus. Most screens use the `Select.svelte` wrapper one level up.
import { Select as SelectPrimitive } from 'bits-ui';
import Trigger from './select-trigger.svelte';
import Content from './select-content.svelte';
import Item from './select-item.svelte';

const Root = SelectPrimitive.Root;
const Group = SelectPrimitive.Group;

export { Root, Group, Trigger, Content, Item, Root as Select, Trigger as SelectTrigger, Content as SelectContent, Item as SelectItem };
