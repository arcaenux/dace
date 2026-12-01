import { createContext, useContext, useState, useEffect, useCallback, useRef, FC, ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { setNativeFullscreen, isNativeFullscreen, isTauriEnvironment } from "./tauriWindow";

interface FocusSpaceContextType {
  isFocusSpace: boolean;
  enterFocusSpace: () => Promise<void>;
  exitFocusSpace: () => Promise<void>;
  toggleFocusSpace: () => Promise<void>;
  fullscreenError: string | null;
  clearFullscreenError: () => void;
}

const FocusSpaceContext = createContext<FocusSpaceContextType | null>(null);

export const FocusSpaceProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const [isFocusSpace, setIsFocusSpace] = useState<boolean>(false);
  const [fullscreenError, setFullscreenError] = useState<string | null>(null);
  // Resizes while full screen is still switching on must not count as leaving it.
  const settleUntilRef = useRef(0);
  // Only follow the window out of full screen if it really went full screen.
  const nativeFullscreenRef = useRef(false);

  const enterFocusSpace = useCallback(async () => {
    try {
      setFullscreenError(null);
      settleUntilRef.current = Date.now() + 1000;
      setIsFocusSpace(true);
      nativeFullscreenRef.current = await setNativeFullscreen(true);
      settleUntilRef.current = Date.now() + 500;
    } catch (err) {
      console.error("[FocusSpace] Failed to enter fullscreen:", err);
      setFullscreenError(err instanceof Error ? err.message : "Failed to enter OS fullscreen mode");
      // Keep internal Focus Space active in UI even if native OS fullscreen encountered an error
    }
  }, []);

  const exitFocusSpace = useCallback(async () => {
    try {
      setFullscreenError(null);
      setIsFocusSpace(false);
      await setNativeFullscreen(false);
    } catch (err) {
      console.error("[FocusSpace] Failed to exit fullscreen:", err);
    }
  }, []);

  const toggleFocusSpace = useCallback(async () => {
    if (isFocusSpace) {
      await exitFocusSpace();
    } else {
      await enterFocusSpace();
    }
  }, [isFocusSpace, enterFocusSpace, exitFocusSpace]);

  const clearFullscreenError = useCallback(() => {
    setFullscreenError(null);
  }, []);

  // Sync state if OS triggers fullscreen change (e.g. user pressed OS shortcut or browser fullscreen event)
  useEffect(() => {
    const handleFullscreenChange = async () => {
      if (Date.now() < settleUntilRef.current || !nativeFullscreenRef.current) return;
      const active = await isNativeFullscreen();
      // If OS exited fullscreen but internal state is still true, harmonize
      if (!active && isFocusSpace) {
        setIsFocusSpace(false);
      }
    };

    document.addEventListener("fullscreenchange", handleFullscreenChange);

    // A native window never fires `fullscreenchange`; it resizes instead (the
    // window manager's own full-screen key on Linux, Windows Snap, and so on).
    let unlistenResize: (() => void) | null = null;
    let disposed = false;
    if (isFocusSpace && isTauriEnvironment()) {
      getCurrentWindow()
        .onResized(() => void handleFullscreenChange())
        .then((unlisten) => {
          if (disposed) unlisten();
          else unlistenResize = unlisten;
        })
        .catch(() => {
          // Window events unavailable: the DOM listener above still applies.
        });
    }

    return () => {
      disposed = true;
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      unlistenResize?.();
    };
  }, [isFocusSpace]);

  return (
    <FocusSpaceContext.Provider
      value={{
        isFocusSpace,
        enterFocusSpace,
        exitFocusSpace,
        toggleFocusSpace,
        fullscreenError,
        clearFullscreenError,
      }}
    >
      {children}
    </FocusSpaceContext.Provider>
  );
};

export function useFocusSpace(): FocusSpaceContextType {
  const context = useContext(FocusSpaceContext);
  if (!context) {
    throw new Error("useFocusSpace must be used within a FocusSpaceProvider");
  }
  return context;
}
