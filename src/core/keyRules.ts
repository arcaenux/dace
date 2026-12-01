import type { WorkspaceActivityId } from "./types.ts";

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">;

/**
 * Keys the embedded browser engine (WebView2 on Windows, WebKitGTK on Linux)
 * would otherwise act on: reload (losing unsaved work), print, find bar,
 * caret browsing, history and downloads. Ctrl+Shift+R is left to the Reader,
 * where it starts Speed Read.
 */
export function isBrowserEngineKey(
  e: KeyLike,
  activeActivity: WorkspaceActivityId
): boolean {
  if (e.key === "F5" || e.key === "F7" || e.key === "F3" || e.key === "BrowserRefresh") return true;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod || e.altKey) return false;
  const key = e.key.toLowerCase();
  if (key === "r") return !(e.shiftKey && activeActivity === "reader");
  if (e.shiftKey) return false;
  return key === "p" || key === "f" || key === "g" || key === "h" || key === "j";
}

/**
 * Shortcuts that still reach the app while the Terminal has focus. Keys a
 * shell uses (Ctrl+K, Ctrl+R, Ctrl+B, Ctrl+N, Ctrl+O, Ctrl+S, …) stay with
 * the shell; Ctrl+Shift+C / V are the terminal's own copy and paste.
 */
export function isAppShortcutInTerminal(
  e: KeyLike
): boolean {
  if (e.key === "F11") return true;
  const mod = e.ctrlKey || e.metaKey;
  if (e.altKey && !mod && /^Digit[1-6]$/.test(e.code ?? "")) return true;
  if (mod && e.shiftKey && !e.altKey) {
    const key = e.key.toLowerCase();
    return key === "p" || key === "a" || key === "l" || key === "f";
  }
  return false;
}

export const ALT_DIGIT_ACTIVITIES: readonly WorkspaceActivityId[] = [
  "workspace",
  "knowledge-desk",
  "knowledge-graph",
  "reader",
  "settings",
  "terminal",
];

/** Workspace for an Alt+digit press, matched by physical key first. */
export function altDigitActivity(e: KeyLike): WorkspaceActivityId | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  const digit = /^Digit([1-6])$/.exec(e.code ?? "")?.[1] ?? (/^[1-6]$/.test(e.key) ? e.key : null);
  return digit ? ALT_DIGIT_ACTIVITIES[Number(digit) - 1] ?? null : null;
}
