// A pane's back/forward history, as in a browser or the Windows Explorer: going
// somewhere new puts the folder left behind on the back list and forgets the forward
// one; going back moves the current folder onto the forward list, and forward undoes
// that. Each pane keeps its own.

export interface History {
  back: string[];
  current: string | null;
  forward: string[];
}

export const EMPTY_HISTORY: History = { back: [], current: null, forward: [] };

/** How many folders back a pane remembers. */
const LIMIT = 100;

/** The pane now shows `path`, reached some other way than back or forward. */
export function visit(history: History, path: string): History {
  if (path === history.current) return history;
  if (history.current === null) return { back: [], current: path, forward: [] };
  return { back: [...history.back, history.current].slice(-LIMIT), current: path, forward: [] };
}

/** One step back: the history after it and where it goes, or null with nowhere to go. */
export function back(history: History): { history: History; path: string } | null {
  const path = history.back.at(-1);
  if (path === undefined || history.current === null) return null;
  return {
    path,
    history: { back: history.back.slice(0, -1), current: path, forward: [history.current, ...history.forward] }
  };
}

/** One step forward, undoing a step back. */
export function forward(history: History): { history: History; path: string } | null {
  const [path, ...rest] = history.forward;
  if (path === undefined || history.current === null) return null;
  return { path, history: { back: [...history.back, history.current], current: path, forward: rest } };
}
