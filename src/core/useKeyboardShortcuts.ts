import { useEffect } from "react";
import type { WorkspaceIntentRequest } from "./appIntents.ts";
import { OverlayType, WorkspaceActivityId } from "./types";
import { areShortcutsBlocked } from "./useDismissable.ts";
import { allowsNativeContextMenu, altDigitActivity, isBrowserEngineKey, isQuickCaptureShortcut } from "./keyRules.ts";

interface KeyboardShortcutsProps {
  activeOverlay: OverlayType;
  openOverlay: (overlay: OverlayType) => void;
  closeOverlay: () => void;
  toggleFocusSpace: () => Promise<void>;
  isFocusSpace: boolean;
  exitFocusSpace: () => Promise<void>;
  setNotice: (message: string) => void;
  activeActivity: WorkspaceActivityId;
  setActiveActivity: (act: WorkspaceActivityId) => void;
  requestIntent: (request: WorkspaceIntentRequest) => void;
  onToggleNav?: () => void;
  onToggleColorMode?: () => void;
  onToggleAssistant?: () => void;
  onToggleDocuments?: () => void;
  onOpenSearch?: () => void;
}

/** Hides the browser engine's right-click menu outside text (see keyRules). */
export function useNativeContextMenuGuard() {
  useEffect(() => {
    // Development builds keep it, for Inspect Element.
    if (import.meta.env?.DEV) return;
    const handleContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const selected = window.getSelection()?.toString() ?? "";
      if (!allowsNativeContextMenu(e.target, selected)) e.preventDefault();
    };
    window.addEventListener("contextmenu", handleContextMenu);
    return () => window.removeEventListener("contextmenu", handleContextMenu);
  }, []);
}

export function useKeyboardShortcuts({
  activeOverlay,
  openOverlay,
  closeOverlay,
  toggleFocusSpace,
  isFocusSpace,
  exitFocusSpace,
  setNotice,
  activeActivity,
  setActiveActivity,
  requestIntent,
  onToggleNav,
  onToggleColorMode,
  onToggleAssistant,
  onToggleDocuments,
  onOpenSearch,
}: KeyboardShortcutsProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Escape and other keys may already be claimed by a focused overlay.
      if (e.defaultPrevented) return;

      // Development builds keep F5 / Ctrl+R so the page can be reloaded.
      if (!import.meta.env?.DEV && isBrowserEngineKey(e, activeActivity)) {
        e.preventDefault();
        return;
      }
      // Modal surfaces such as the Speed Reader own the keyboard while open.
      if (areShortcutsBlocked()) return;

      const isInput =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable);

      const isMac = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform);
      const modifier = isMac ? e.metaKey : e.ctrlKey;

      // 1. F11: Toggle Focus Space (always global)
      if (e.key === "F11") {
        e.preventDefault();
        toggleFocusSpace();
        return;
      }

      // 2. Escape: Hierarchical dismissal
      if (e.key === "Escape") {
        // Only claim Escape when it does something, so editors and menus keep it.
        if (activeOverlay !== null) {
          e.preventDefault();
          closeOverlay();
          return;
        }

        if (isFocusSpace) {
          e.preventDefault();
          void exitFocusSpace();
          setNotice("Exited Focus Space");
          return;
        }
        return;
      }

      // Ctrl+P (or Cmd+P): Quick open a document by title (also blocks browser print)
      if (modifier && (e.key === "p" || e.key === "P") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (activeOverlay === "quick-open") {
          closeOverlay();
        } else {
          openOverlay("quick-open");
        }
        return;
      }

      // 3. Ctrl+K (or Cmd+K): Open/toggle Command Palette
      if (modifier && (e.key === "k" || e.key === "K") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (activeOverlay === "command-palette") {
          closeOverlay();
        } else {
          openOverlay("command-palette");
        }
        return;
      }

      // 3.1. Ctrl+B (or Cmd+B): Toggle Navigation Rail
      if (modifier && (e.key === "b" || e.key === "B") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        onToggleNav?.();
        return;
      }

      // 3.2. Ctrl+Shift+L (or Cmd+Shift+L): Toggle Light / Dark Appearance
      if (modifier && e.shiftKey && (e.key === "l" || e.key === "L") && !e.altKey) {
        e.preventDefault();
        onToggleColorMode?.();
        return;
      }

      // Ctrl+Shift+A: side browser (ChatGPT, Gemini, …) next to the work
      if (modifier && e.shiftKey && (e.key === "a" || e.key === "A") && !e.altKey) {
        e.preventDefault();
        onToggleAssistant?.();
        return;
      }

      // 4. Ctrl+Shift+P: Shortcut Discovery reference
      if (modifier && e.shiftKey && (e.key === "p" || e.key === "P") && !e.altKey) {
        e.preventDefault();
        if (activeOverlay === "shortcut-reference") {
          closeOverlay();
        } else {
          openOverlay("shortcut-reference");
        }
        return;
      }

      // Do not trigger global workspace shortcuts behind an active modal overlay
      if (activeOverlay !== null) {
        return;
      }

      if (isQuickCaptureShortcut(e)) {
        e.preventDefault();
        openOverlay("quick-capture");
        return;
      }

      // Ctrl+Shift+E: documents panel, beside any workspace
      if (modifier && e.shiftKey && (e.key === "e" || e.key === "E") && !e.altKey) {
        e.preventDefault();
        onToggleDocuments?.();
        return;
      }

      // 5. Ctrl+S: Save Active Document
      if (modifier && (e.key === "s" || e.key === "S") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (activeActivity === "knowledge-desk" || activeActivity === "reader") {
          requestIntent({ type: "save-active" });
        } else {
          setNotice("No active document to save. (Switch to Notes)");
        }
        return;
      }

      // 6. Ctrl+N: Create Knowledge Record (prevent browser new window)
      if (modifier && (e.key === "n" || e.key === "N") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        requestIntent({ type: "new-record" });
        return;
      }

      // 6.1. Ctrl+O: Import documents (prevent browser open file)
      if (modifier && (e.key === "o" || e.key === "O") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        requestIntent({ type: "import-attachment" });
        return;
      }

      // 7. Ctrl+Shift+F: Search everything
      if (modifier && e.shiftKey && (e.key === "f" || e.key === "F") && !e.altKey) {
        e.preventDefault();
        onOpenSearch?.();
        return;
      }

      // 7.1. Alt+Shift+1 / 2 / 3: Reader layouts (globally advertised shortcuts)
      if (e.altKey && e.shiftKey && !modifier && !isInput) {
        if (e.code === "Digit1" || e.key === "1" || e.key === "!") {
          e.preventDefault();
          requestIntent({ type: "reader-mode", mode: "reading" });
          return;
        } else if (e.code === "Digit2" || e.key === "2" || e.key === "@") {
          e.preventDefault();
          requestIntent({ type: "reader-mode", mode: "research" });
          return;
        } else if (e.code === "Digit3" || e.key === "3" || e.key === "#") {
          e.preventDefault();
          requestIntent({ type: "reader-mode", mode: "writing" });
          return;
        }
      }

      // 8. Alt+1 … Alt+6: workspaces. Match the physical key so layouts whose
      // number row types other characters (AZERTY, …) still work.
      const altTarget = altDigitActivity(e);
      if (altTarget) {
        e.preventDefault();
        setActiveActivity(altTarget);
        return;
      }

      // Input isolation: do not trigger single-key shortcuts when typing in inputs
      if (isInput) {
        return;
      }

      // 9. Quick help '?' when outside inputs
      if (e.key === "?" && !modifier && !e.altKey) {
        e.preventDefault();
        openOverlay("shortcut-reference");
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    activeOverlay,
    openOverlay,
    closeOverlay,
    toggleFocusSpace,
    isFocusSpace,
    exitFocusSpace,
    setNotice,
    activeActivity,
    setActiveActivity,
    requestIntent,
    onToggleNav,
    onToggleColorMode,
    onToggleAssistant,
    onToggleDocuments,
    onOpenSearch,
  ]);
}
