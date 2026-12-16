import { writable } from 'svelte/store';
import { moveFolder, NO_FOLDER_PREFS, renameIn, type FolderPrefs, type FolderSort } from '$lib/screens/dashboardSections';

// Which dashboard sections are collapsed (keys from screens/dashboardSections.ts). A
// per-machine view preference, so localStorage is enough: losing it just opens every
// section again. The Remote Desktop screen and the Snippets tab have their own sets
// under their own keys.
function load(storageKey: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function save(storageKey: string, keys: Set<string>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify([...keys]));
  } catch {
    // localStorage unavailable: collapsing still works for this run.
  }
}

function createCollapsedSections(storageKey: string) {
  const { subscribe, update } = writable<Set<string>>(load(storageKey));
  return {
    subscribe,
    toggle(key: string): void {
      update((keys) => {
        const next = new Set(keys);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        save(storageKey, next);
        return next;
      });
    },
    /** Keeps a renamed folder's section collapsed (or not) under its new key. */
    rename(from: string, to: string): void {
      update((keys) => {
        if (!keys.has(from)) return keys;
        const next = new Set([...keys].map((k) => (k === from ? to : k)));
        save(storageKey, next);
        return next;
      });
    }
  };
}

export const collapsedSections = createCollapsedSections('remoty-dashboard-collapsed');
export const rdpCollapsedSections = createCollapsedSections('remoty-rdp-collapsed');
export const snippetCollapsedSections = createCollapsedSections('remoty-snippets-collapsed');

// The dashboard's folders, kept so a folder stays until it's removed — also while it
// has no host in it (just made with "New folder", or its last card dragged out). A
// host's own `folder` still decides where its card goes; this only keeps the empty
// sections. Saved in the settings store, since it's the user's organisation rather than
// a view preference. The Remote Desktop screen keeps its folders apart, under its own key.

async function settings() {
  const { loadSettingsStore } = await import('$lib/ipc/settingsStore');
  return loadSettingsStore();
}

function createKeptFolders(settingsKey: string) {
  const { subscribe, update } = writable<string[]>([]);
  let loading: Promise<void> | undefined;

  function persist(folders: string[]): void {
    void settings()
      .then((s) => s.set(settingsKey, folders))
      .catch(() => {
        // No Electron bridge (tests): kept for this run only.
      });
  }

  /** Reads the saved list, once. */
  function load(): Promise<void> {
    loading ??= (async () => {
      try {
        const saved = await (await settings()).get<unknown>(settingsKey);
        if (Array.isArray(saved)) {
          update(() => [...new Set(saved.filter((f): f is string => typeof f === 'string' && f.trim() !== ''))]);
        }
      } catch {
        // No Electron bridge: start empty.
      }
    })();
    return loading;
  }

  // Every change waits for the saved list, so an early one can't overwrite it.
  function change(fn: (folders: string[]) => string[]): void {
    void load().then(() =>
      update((folders) => {
        const next = fn(folders);
        if (next.length === folders.length && next.every((f, i) => f === folders[i])) return folders;
        persist(next);
        return next;
      })
    );
  }

  return {
    subscribe,
    load,
    add(name: string): void {
      change((folders) => (folders.includes(name.trim()) ? folders : [...folders, name.trim()]));
    },
    /** Keeps every folder hosts are in, so it outlives its last card. */
    keepAll(names: string[]): void {
      change((folders) => {
        const missing = names.filter((n) => !folders.includes(n));
        return missing.length > 0 ? [...folders, ...missing] : folders;
      });
    },
    remove(name: string): void {
      change((folders) => folders.filter((f) => f !== name));
    },
    rename(from: string, to: string): void {
      change((folders) => [...new Set(renameIn(folders, from, to))]);
    }
  };
}

export const keptFolders = createKeptFolders('dashboardFolders');
export const rdpKeptFolders = createKeptFolders('remoteDesktopFolders');

// How the folders are arranged (the gear in a folder's header): their order, and which
// ones list their cards by name. Saved in the settings store next to the kept folders.
function createFolderPrefs(settingsKey: string) {
  const { subscribe, update } = writable<FolderPrefs>(NO_FOLDER_PREFS);
  let loading: Promise<void> | undefined;

  function load(): Promise<void> {
    loading ??= (async () => {
      try {
        const saved = await (await settings()).get<unknown>(settingsKey);
        if (saved && typeof saved === 'object') {
          const { order, sort } = saved as Partial<FolderPrefs>;
          update(() => ({
            order: Array.isArray(order) ? order.filter((f): f is string => typeof f === 'string') : [],
            sort: Object.fromEntries(
              Object.entries(sort && typeof sort === 'object' ? sort : {}).filter(([, v]) => v === 'name')
            ) as Record<string, FolderSort>
          }));
        }
      } catch {
        // No Electron bridge: alphabetical, as saved.
      }
    })();
    return loading;
  }

  function change(fn: (prefs: FolderPrefs) => FolderPrefs): Promise<void> {
    return load().then(() =>
      update((prefs) => {
        const next = fn(prefs);
        void settings()
          .then((s) => s.set(settingsKey, next))
          .catch(() => {
            // No Electron bridge (tests): kept for this run only.
          });
        return next;
      })
    );
  }

  return {
    subscribe,
    load,
    /** Saves a folder's settings: its name (renamed everywhere it is listed), its
     *  place in `shown` (every folder, top first, as on screen now) and its sort. */
    apply(from: string, to: string, shown: string[], position: number, sort: FolderSort): Promise<void> {
      return change((prefs) => {
        const sorts = { ...prefs.sort };
        delete sorts[from];
        if (sort === 'name') sorts[to] = 'name';
        return { order: moveFolder(renameIn(shown, from, to), to, position), sort: sorts };
      });
    }
  };
}

export const folderPrefs = createFolderPrefs('dashboardFolderPrefs');
export const rdpFolderPrefs = createFolderPrefs('remoteDesktopFolderPrefs');

// Whether the dashboard shows only the hosts that are online, or all of them. Remembered
// on this machine, like the collapsed sections.
const ONLINE_ONLY_KEY = 'remoty-dashboard-online-only';

function createOnlineOnly() {
  let initial = false;
  try {
    initial = localStorage.getItem(ONLINE_ONLY_KEY) === 'true';
  } catch {
    // localStorage unavailable: all hosts.
  }
  const { subscribe, update } = writable<boolean>(initial);
  return {
    subscribe,
    toggle(): void {
      update((on) => {
        try {
          localStorage.setItem(ONLINE_ONLY_KEY, String(!on));
        } catch {
          // Still switches for this run.
        }
        return !on;
      });
    }
  };
}

export const onlineOnly = createOnlineOnly();
