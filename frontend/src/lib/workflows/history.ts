/** The last changes that can be taken back. */
const MAX_STEPS = 100;
/** Changes of the same field in quick succession are one change: a word, not each letter. */
const TYPING_MS = 1500;

export interface History<State> {
  past: readonly State[];
  present: State;
  future: readonly State[];
  /** Field and time of the last change. */
  last: { field: string; at: number } | null;
}

export function startHistory<State>(present: State): History<State> {
  return { past: [], present, future: [], last: null };
}

export function change<State>(
  history: History<State>,
  next: State,
  field: string | null,
  now: number,
): History<State> {
  if (next === history.present) return history;
  const typing =
    field !== null && history.last?.field === field && now - history.last.at < TYPING_MS;
  return {
    past: typing ? history.past : [...history.past, history.present].slice(-MAX_STEPS),
    present: next,
    future: [],
    last: field === null ? null : { field, at: now },
  };
}

export function undo<State>(history: History<State>): History<State> {
  const previous = history.past.at(-1);
  if (previous === undefined) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    last: null,
  };
}

export function redo<State>(history: History<State>): History<State> {
  const [next, ...future] = history.future;
  if (next === undefined) return history;
  return { past: [...history.past, history.present], present: next, future, last: null };
}
