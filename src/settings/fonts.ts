export const DEFAULT_APP_FONT = "Inter";
export const DEFAULT_TEXT_FONT = "Inter";
export const DEFAULT_HEADING_FONT = "EB Garamond";
export const DEFAULT_CODE_FONT = "System Monospace";
export const SAME_AS_READING_FONT = "same-as-reading";

export const FONT_FALLBACKS = {
  app: '"Aptos", "Segoe UI", system-ui, Roboto, "Helvetica Neue", Arial, sans-serif',
  text: '"Aptos", "Segoe UI", system-ui, Roboto, "Helvetica Neue", Arial, sans-serif',
  display: '"EB Garamond", "Georgia", "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Courier New", monospace',
} as const;

export interface SystemFont {
  family: string;
  style: string | null;
  source: string;
  path: string | null;
}

const UNSAFE_FONT_CHARS = /[\u0000-\u001f\u007f,;:{}()<>"'\\]/g;

/**
 * Installed font names are untrusted input from the OS and from persisted
 * settings. Strip CSS syntax characters so a family can only ever be used as
 * a quoted font-family value, never as arbitrary CSS.
 */
export function sanitizeFontFamily(value: unknown, fallback = DEFAULT_APP_FONT): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(UNSAFE_FONT_CHARS, "").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 120) || fallback;
}

export function fontStack(
  family: unknown,
  role: keyof typeof FONT_FALLBACKS = "app"
): string {
  const safeFamily = sanitizeFontFamily(family);
  return `"${safeFamily}", ${FONT_FALLBACKS[role]}`;
}

export function codeFontStack(codeFont: unknown): string {
  const family = sanitizeFontFamily(codeFont, DEFAULT_CODE_FONT);
  return family === DEFAULT_CODE_FONT ? FONT_FALLBACKS.mono : fontStack(family, "mono");
}

export function headingFontStack(headingFont: unknown, readingFont: unknown): string {
  const family = headingFont === SAME_AS_READING_FONT ? readingFont : headingFont;
  return fontStack(family, "display");
}

/** Read a resolved font stack from CSS custom properties, with a safe fallback. */
export function readFontStack(variable: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  return value || fallback;
}
