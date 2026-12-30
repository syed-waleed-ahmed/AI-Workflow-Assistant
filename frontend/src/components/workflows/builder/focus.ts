/**
 * A place of the builder that takes the focus when what had it is gone, or when something new is
 * shown: the settings beside the list, the row of a step, the start of an empty workflow, or the
 * list of problems.
 */
export type FocusTarget =
  { at: "settings" } | { at: "step"; id: string } | { at: "begin" } | { at: "problems" };

function find(root: HTMLElement, target: FocusTarget): HTMLElement | null {
  switch (target.at) {
    case "settings":
      return root.querySelector<HTMLElement>("[data-settings-heading]");
    case "begin":
      return root.querySelector<HTMLElement>("[data-begin]");
    case "problems":
      return root.querySelector<HTMLElement>("[data-problems]");
    case "step": {
      const rows = root.querySelectorAll<HTMLElement>("[data-step]");
      return [...rows].find((row) => row.dataset.step === target.id) ?? null;
    }
  }
}

/**
 * Puts the focus on a place inside one builder. Other pages stay in the document after they were
 * left, so the search never leaves `root`. False when the place is not there (yet).
 */
export function focusOn(root: HTMLElement | null, target: FocusTarget): boolean {
  const element = root ? find(root, target) : null;
  element?.focus();
  return element !== null;
}
