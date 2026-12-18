/**
 * The group under the pointer during a drag. Shared because files dragged from
 * the desktop arrive as native window events in the shell, while documents are
 * dragged inside the panel; both highlight the same rows.
 */
let target: string | null = null;
const listeners = new Set<() => void>();

export function getDropTarget(): string | null {
  return target;
}

export function setDropTarget(collectionId: string | null): void {
  if (target === collectionId) return;
  target = collectionId;
  listeners.forEach((listener) => listener());
}

export function subscribeDropTarget(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Rows of a stored group, and the documents in it, carry `data-docs-group`. */
export function groupAtPoint(x: number, y: number): string | null {
  const element = document.elementFromPoint(x, y);
  return element?.closest<HTMLElement>("[data-docs-group]")?.dataset.docsGroup ?? null;
}
