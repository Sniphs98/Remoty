<script lang="ts">
  // The app's own title bar, VS Code style: a draggable strip across the whole window
  // with a search field in the middle that opens the ⌘K / Ctrl+K palette. The OS window
  // buttons sit over its ends (traffic lights left on macOS, native overlay right on
  // Windows/Linux — see packages/electron/src/titleBar.ts); the --appbar-inset-* tokens
  // keep this strip's own controls clear of them.
  import { Icon } from '$lib/theme';
  import { palette } from '$lib/stores/palette';
  import { theme } from '$lib/stores/theme';
  import { popupAppMenu, syncTitleBarColors } from '$lib/ipc/titleBar';

  const os =
    typeof document === 'undefined' ? '' : (document.documentElement.getAttribute('data-os') ?? '');
  const isMac = os === 'macos';
  const shortcut = isMac ? '⌘K' : 'Ctrl+K';

  // The overlay buttons follow the theme: the effect re-runs on every flip, after
  // `data-theme` (and so the CSS tokens) already changed.
  $effect(() => {
    void $theme;
    syncTitleBarColors();
  });

  function openMenu(e: MouseEvent): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    popupAppMenu(r.left, r.bottom);
  }
</script>

<header
  class="titlebar relative col-span-2 col-start-1 row-start-1 flex h-[var(--appbar-h)] items-center border-b border-default bg-surface"
  style="padding-left: var(--appbar-inset-left); padding-right: var(--appbar-inset-right);"
>
  {#if !isMac && os}
    <button
      type="button"
      class="no-drag ml-1.5 grid h-7 w-8 place-items-center rounded-md text-muted transition hover:bg-surface-inset hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      title="Menu"
      aria-label="Application menu"
      onclick={openMenu}
    >
      <Icon name="menu" size={16} />
    </button>
  {/if}

  <!-- Centred on the window, not on the space between the window buttons, like VS Code. -->
  <button
    type="button"
    class="no-drag absolute left-1/2 top-1/2 flex h-[1.625rem] w-[min(36rem,calc(100vw-22rem))] -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-md border border-default bg-surface-inset px-2.5 text-left text-xs text-muted transition hover:border-strong hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    title="Search hosts and sessions ({shortcut})"
    aria-label="Search hosts and sessions"
    aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
    onclick={() => palette.open()}
  >
    <Icon name="search" size={14} />
    <span class="min-w-0 flex-1 truncate">Search hosts and sessions</span>
    <kbd class="shrink-0 font-sans text-[0.6875rem] tracking-wide text-faint">{shortcut}</kbd>
  </button>
</header>

<style>
  /* The strip moves the window; its controls must not (Electron's app-region). */
  .titlebar {
    -webkit-app-region: drag;
    user-select: none;
  }
  .no-drag {
    -webkit-app-region: no-drag;
  }
</style>
