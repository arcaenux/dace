import { useCallback, useState } from "react";

const STORAGE_KEY = "dace.documents.tree.open";

type OpenState = Record<string, boolean>;

function readOpenState(): OpenState {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Group open/closed state survives restarts, independently of selection. */
export function useDocumentTreeState() {
  const [openState, setOpenState] = useState<OpenState>(readOpenState);

  const persist = useCallback((next: OpenState) => {
    setOpenState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable: open state just lasts for this session.
    }
  }, []);

  const isOpen = useCallback(
    (id: string, defaultOpen = false) => openState[id] ?? defaultOpen,
    [openState]
  );

  const setOpen = useCallback(
    (id: string, open: boolean) => persist({ ...readOpenState(), [id]: open }),
    [persist]
  );

  const toggle = useCallback(
    (id: string, defaultOpen = false) => setOpen(id, !isOpen(id, defaultOpen)),
    [isOpen, setOpen]
  );

  return { isOpen, toggle, setOpen };
}

export function notifyDocumentsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("dace:documents-changed"));
}
