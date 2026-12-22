/**
 * Dace's four font settings, and the one place that turns them into CSS font
 * stacks. Nothing is bundled: every choice is either a font installed on the
 * device or one of the built-in choices below, which always render exactly
 * what their names say.
 *
 *   Interface            menus, buttons, lists, panels, labels
 *   Notes and documents  the text you read and write
 *   Titles and headings  page titles and headings inside notes
 *   Code                 code, keys and aligned numbers
 */

/** The operating system's interface font (Segoe UI, San Francisco, Roboto…). */
export const SYSTEM_SANS_FONT = "System Sans";
/** The operating system's serif (Georgia on Windows, New York on macOS). */
export const SYSTEM_SERIF_FONT = "System Serif";
/** The operating system's monospace font. Value kept from earlier versions. */
export const SYSTEM_MONO_FONT = "System Monospace";
/** Notes and documents follow the Interface font. */
export const SAME_AS_INTERFACE_FONT = "same-as-interface";
/** Titles follow the Notes and documents font. */
export const SAME_AS_READING_FONT = "same-as-reading";

export const DEFAULT_APP_FONT = SYSTEM_SANS_FONT;
export const DEFAULT_TEXT_FONT = SAME_AS_INTERFACE_FONT;
export const DEFAULT_HEADING_FONT = SYSTEM_SERIF_FONT;
export const DEFAULT_CODE_FONT = SYSTEM_MONO_FONT;

/**
 * Earlier versions defaulted to Inter and EB Garamond, which Dace never
 * shipped: most devices showed a fallback while Settings named a font that
 * was not there. Settings saved before font scheme 2 move to the built-in
 * choices once; a font chosen after that is kept as chosen.
 */
export const FONT_SCHEME_VERSION = 2;
export const LEGACY_FONT_DEFAULTS = { app: "Inter", text: "Inter", heading: "EB Garamond" } as const;

export const FONT_FALLBACKS = {
  sans: 'system-ui, "Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: 'ui-serif, Georgia, Cambria, "Times New Roman", serif',
  mono: 'ui-monospace, SFMono-Regular, "Cascadia Mono", Menlo, Consolas, "Liberation Mono", "Courier New", monospace',
} as const;

export type FontFallback = keyof typeof FONT_FALLBACKS;

/** Built-in choices: stored value, label and the stack it stands for. */
export const BUILT_IN_FONTS: Record<string, { label: string; stack: string; category: FontFallback }> = {
  [SYSTEM_SANS_FONT]: { label: "System sans-serif", stack: FONT_FALLBACKS.sans, category: "sans" },
  [SYSTEM_SERIF_FONT]: { label: "System serif", stack: FONT_FALLBACKS.serif, category: "serif" },
  [SYSTEM_MONO_FONT]: { label: "System monospace", stack: FONT_FALLBACKS.mono, category: "mono" },
};

export const LINKED_FONT_LABELS: Record<string, string> = {
  [SAME_AS_INTERFACE_FONT]: "Same as Interface",
  [SAME_AS_READING_FONT]: "Same as Notes and documents",
};

export interface SystemFont {
  family: string;
  style: string | null;
  source: string;
  path: string | null;
}

export interface FontChoices {
  appFont: string;
  textFont: string;
  headingFont: string;
  codeFont: string;
}

export interface ResolvedFontStacks {
  interface: string;
  reading: string;
  heading: string;
  code: string;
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

export function isBuiltInFont(value: string): boolean {
  return Object.prototype.hasOwnProperty.call(BUILT_IN_FONTS, value);
}

export function isLinkedFont(value: string): boolean {
  return value === SAME_AS_INTERFACE_FONT || value === SAME_AS_READING_FONT;
}

/** Display name for a stored value. */
export function fontLabel(value: string): string {
  return BUILT_IN_FONTS[value]?.label ?? LINKED_FONT_LABELS[value] ?? value;
}

/** A single choice (an installed family or a built-in) as a CSS stack. */
export function fontStack(family: unknown, fallback: FontFallback = "sans"): string {
  const safe = sanitizeFontFamily(family, "");
  if (!safe) return FONT_FALLBACKS[fallback];
  const builtIn = BUILT_IN_FONTS[safe];
  if (builtIn) return builtIn.stack;
  return `"${safe}", ${FONT_FALLBACKS[fallback]}`;
}

/**
 * The four settings as CSS stacks. "Same as" choices follow the setting they
 * name, so one change never has to be repeated in three places.
 */
export function resolveFontStacks(choices: FontChoices): ResolvedFontStacks {
  const iface = fontStack(choices.appFont, "sans");
  const reading = choices.textFont === SAME_AS_INTERFACE_FONT ? iface : fontStack(choices.textFont, "sans");
  const heading =
    choices.headingFont === SAME_AS_READING_FONT
      ? reading
      : choices.headingFont === SAME_AS_INTERFACE_FONT
        ? iface
        : fontStack(choices.headingFont, "serif");
  return { interface: iface, reading, heading, code: fontStack(choices.codeFont, "mono") };
}

export function codeFontStack(codeFont: unknown): string {
  return fontStack(codeFont, "mono");
}

/** Read a resolved font stack from CSS custom properties, with a safe fallback. */
export function readFontStack(variable: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  return value || fallback;
}

/**
 * Normalise stored font settings: sanitise, keep "same as" links where they
 * are allowed, and move pre-scheme-2 phantom defaults to the built-in ones.
 */
export function normalizeFontChoices(raw: Partial<Record<keyof FontChoices, unknown>>, scheme: unknown): FontChoices {
  const legacy = typeof scheme !== "number" || scheme < FONT_SCHEME_VERSION;
  const pick = (value: unknown, fallback: string, links: string[], legacyValue?: string) => {
    if (typeof value === "string" && links.includes(value)) return value;
    const safe = sanitizeFontFamily(value, fallback);
    if (legacy && legacyValue && safe === legacyValue) return fallback;
    return safe;
  };
  return {
    appFont: pick(raw.appFont, DEFAULT_APP_FONT, [], LEGACY_FONT_DEFAULTS.app),
    textFont: pick(raw.textFont, DEFAULT_TEXT_FONT, [SAME_AS_INTERFACE_FONT], LEGACY_FONT_DEFAULTS.text),
    headingFont: pick(raw.headingFont, DEFAULT_HEADING_FONT, [SAME_AS_READING_FONT, SAME_AS_INTERFACE_FONT], LEGACY_FONT_DEFAULTS.heading),
    codeFont: pick(raw.codeFont, DEFAULT_CODE_FONT, []),
  };
}
