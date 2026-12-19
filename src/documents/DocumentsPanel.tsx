import { FC, PointerEvent as ReactPointerEvent, useEffect, useState } from "react";
import { Maximize2, X } from "lucide-react";
import { DocumentsExplorer, type DocumentsExplorerProps } from "./DocumentsExplorer.tsx";
import type { DocumentIndexUiProgress } from "./documentTextApi.ts";

const WIDTH_KEY = "dace.documents.panel.width";
const MIN_WIDTH = 240;
const MAX_WIDTH = 520;

const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));

function readWidth(): number {
  try {
    return clampWidth(Number(window.localStorage.getItem(WIDTH_KEY)) || 300);
  } catch {
    return 300;
  }
}

interface DocumentsPanelProps extends Omit<DocumentsExplorerProps, "variant"> {
  onClose: () => void;
  onOpenLibrary: () => void;
  indexingProgress: DocumentIndexUiProgress;
}

/** The documents tree docked beside any workspace. */
export const DocumentsPanel: FC<DocumentsPanelProps> = ({ onClose, onOpenLibrary, indexingProgress, ...explorer }) => {
  const [width, setWidth] = useState(readWidth);

  useEffect(() => {
    try {
      window.localStorage.setItem(WIDTH_KEY, String(Math.round(width)));
    } catch {
      // Storage unavailable: the width just isn't remembered.
    }
  }, [width]);

  const startResize = (event: ReactPointerEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (moveEvent: PointerEvent) =>
      setWidth(clampWidth(startWidth + moveEvent.clientX - startX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <aside className="docs-panel" style={{ width }} aria-label="Documents panel">
      <header className="docs-panel-head">
        <span className="docs-panel-title">Documents</span>
        <button
          type="button"
          className="docs-icon-btn"
          onClick={onOpenLibrary}
          title="Open full Library"
          aria-label="Open full Library"
        >
          <Maximize2 size={13} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="docs-icon-btn"
          onClick={onClose}
          title="Close panel (Ctrl+Shift+E)"
          aria-label="Close documents panel"
        >
          <X size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </header>
      {indexingProgress.active && indexingProgress.total > 0 && (
        <div className="document-index-progress" role="status" aria-live="polite">
          Indexing {Math.min(indexingProgress.completed + 1, indexingProgress.total)} of {indexingProgress.total}
        </div>
      )}
      <DocumentsExplorer variant="panel" {...explorer} />
      <div
        className="docs-panel-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize documents panel"
        onPointerDown={startResize}
      />
    </aside>
  );
};
