<script lang="ts">
  // The fixed regions (tech-gui.md §2): title bar with the search field (full-width
  // top), sidebar (left), content (one thing), status bar (full-width bottom). Content is passed in; the chrome is fixed. The
  // sidebar column width follows the collapse store; collapse is manual only — the
  // header button or ⌘B/Ctrl+B, never navigation.
  import type { Snippet } from 'svelte';
  import Sidebar from './Sidebar.svelte';
  import TitleBar from './TitleBar.svelte';
  import StatusBar from './StatusBar.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import KeySetupProgress from '$lib/screens/KeySetupProgress.svelte';
  import ZshInstallProgress from '$lib/screens/ZshInstallProgress.svelte';
  import AutomationRunProgress from '$lib/screens/AutomationRunProgress.svelte';
  import UpdateBanner from './UpdateBanner.svelte';
  import SudoDialog from './SudoDialog.svelte';
  import { sidebarCollapsed, isCollapseChord } from '$lib/stores/ui';

  let { children }: { children: Snippet } = $props();

  function onKeydown(e: KeyboardEvent): void {
    if (isCollapseChord(e)) {
      e.preventDefault();
      sidebarCollapsed.toggle();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="relative grid h-screen grid-rows-[auto_1fr_auto] overflow-hidden bg-bg text-fg transition-[grid-template-columns] duration-200 ease-out {$sidebarCollapsed
    ? 'grid-cols-[var(--rail-w)_1fr]'
    : 'grid-cols-[15rem_1fr]'}"
>
  <TitleBar />
  <Sidebar />
  <main class="col-start-2 row-start-2 min-h-0 overflow-hidden">
    {@render children()}
  </main>
  <StatusBar />
  <CommandPalette />
  <KeySetupProgress />
  <ZshInstallProgress />
  <AutomationRunProgress />
  <UpdateBanner />
  <SudoDialog />
</div>
