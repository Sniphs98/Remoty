<script lang="ts">
  // A folder's settings, from the gear in its section header (Dashboard and Remote
  // Desktop): its name, where it sits among the other folders, and how its cards are
  // listed. The screen does the saving: renaming moves every card in the folder.
  import Modal from './Modal.svelte';
  import Select from './Select.svelte';
  import { Button } from '$lib/theme';
  import { folderNameProblem, type FolderSort } from '$lib/screens/dashboardSections';

  let {
    folder,
    folders,
    sort,
    noun,
    onSave,
    onCancel
  }: {
    folder: string;
    /** Every folder, top first, as shown now. */
    folders: string[];
    sort: FolderSort;
    /** What the folder holds, for the labels: "hosts" or "connections". */
    noun: string;
    onSave: (name: string, position: number, sort: FolderSort) => Promise<void>;
    onCancel: () => void;
  } = $props();

  // Seeded once; the dialog is remounted per open.
  // svelte-ignore state_referenced_locally
  let name = $state(folder);
  // svelte-ignore state_referenced_locally
  const others = folders.filter((f) => f !== folder);
  // The position is the index among the others it goes before: '0' is the top.
  // svelte-ignore state_referenced_locally
  let position = $state(String(Math.max(0, folders.indexOf(folder))));
  // svelte-ignore state_referenced_locally
  let sortBy = $state<FolderSort>(sort);
  let error = $state<string | null>(null);
  let saving = $state(false);

  // svelte-ignore state_referenced_locally
  const dirty = $derived(name.trim() !== folder || position !== String(folders.indexOf(folder)) || sortBy !== sort);

  async function save(): Promise<void> {
    const problem = folderNameProblem(name, folders, folder);
    if (problem) {
      error = problem;
      throw new Error(problem);
    }
    saving = true;
    error = null;
    try {
      await onSave(name.trim(), Number(position), sortBy);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      throw e;
    } finally {
      saving = false;
    }
  }

  const field =
    'w-full rounded-lg bg-surface-inset px-3 py-2 text-sm text-fg outline-none placeholder:text-faint ' +
    'focus-visible:ring-2 focus-visible:ring-focus';
</script>

<Modal label="Folder settings" onClose={onCancel} {dirty} onSave={save}>
  <form
    class="space-y-3 px-5 py-4"
    onsubmit={(e) => {
      e.preventDefault();
      save().catch(() => {
        // The reason shows below.
      });
    }}
  >
    <h2 class="text-sm font-semibold">Folder settings</h2>
    <label class="block space-y-1 text-xs font-medium text-muted">
      <span>Name</span>
      <input bind:value={name} class={field} />
    </label>
    {#if others.length > 0}
      <label class="block space-y-1 text-xs font-medium text-muted">
        <span>Position</span>
        <Select
          bind:value={position}
          class={field}
          aria-label="Position"
          options={[{ value: '0', label: 'At the top' }, ...others.map((other, i) => ({ value: String(i + 1), label: `After ${other}` }))]}
        />
      </label>
    {/if}
    <label class="block space-y-1 text-xs font-medium text-muted">
      <span>Sort {noun}</span>
      <Select
        bind:value={sortBy as string}
        class={field}
        aria-label="Sort {noun}"
        options={[
          { value: 'saved', label: 'As added' },
          { value: 'name', label: 'By name (A–Z)' }
        ]}
      />
    </label>
    {#if name.trim() !== folder}
      <p class="text-xs text-faint">Renaming moves every one of its {noun} to the new name.</p>
    {/if}
    {#if error}<p class="text-xs text-status-crit">{error}</p>{/if}
    <div class="flex justify-end gap-2 pt-1">
      <Button variant="ghost" onclick={onCancel}>Cancel</Button>
      <Button variant="primary" type="submit" disabled={saving}>Save</Button>
    </div>
  </form>
</Modal>
