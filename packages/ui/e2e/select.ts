import { expect, type Locator } from '@playwright/test';

// The app's dropdowns are shadcn-svelte Selects (bits-ui): a combobox button whose
// list opens in a portal. These stand in for a native select's `selectOption` and
// `toHaveValue`. The trigger carries the chosen value as `data-value`.

/** Opens `trigger` and picks the option with this value (or this exact label). */
export async function pick(trigger: Locator, choice: string | { label: string }): Promise<void> {
  await trigger.click();
  const page = trigger.page();
  const option =
    typeof choice === 'string'
      ? page.locator(`[role="option"][data-value="${choice}"]`)
      : page.getByRole('option', { name: choice.label, exact: true });
  await option.click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

/** `trigger` shows the option with this value. */
export async function expectChoice(trigger: Locator, value: string): Promise<void> {
  await expect(trigger).toHaveAttribute('data-value', value);
}
