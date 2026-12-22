import {
  BUILT_IN_FONTS,
  DEFAULT_APP_FONT,
  DEFAULT_CODE_FONT,
  DEFAULT_HEADING_FONT,
  DEFAULT_TEXT_FONT,
  SAME_AS_INTERFACE_FONT,
  SAME_AS_READING_FONT,
  SYSTEM_MONO_FONT,
  SYSTEM_SANS_FONT,
  SYSTEM_SERIF_FONT,
  fontLabel,
  isBuiltInFont,
  isLinkedFont,
  resolveFontStacks,
  sanitizeFontFamily,
  type FontChoices,
  type SystemFont,
} from "./fonts.ts";

export type FontFilter = "all" | "serif" | "sans" | "mono";
export type FontRole = "interface" | "reading" | "heading" | "code";
export type FontChoiceGroup = "Built in" | "Recently used" | "Installed fonts";

export interface FontPickerChoice {
  /** Stored value: an installed family, a built-in key or a "same as" link. */
  value: string;
  label: string;
  /** What the choice renders with, "same as" links resolved. */
  stack: string;
  /** For "same as" links: the font they follow right now. */
  detail: string | null;
  group: FontChoiceGroup;
  category: Exclude<FontFilter, "all">;
  installed: boolean;
  isDefault: boolean;
}

export const RECENT_FONTS_KEY = "dace.font-picker.recent.v1";
export const FONT_PREVIEW_SENTENCE = "The quick brown fox jumps over the lazy dog.";
const MAX_RECENT_FONTS = 8;

export const ROLE_DEFAULTS: Record<FontRole, string> = {
  interface: DEFAULT_APP_FONT,
  reading: DEFAULT_TEXT_FONT,
  heading: DEFAULT_HEADING_FONT,
  code: DEFAULT_CODE_FONT,
};

const ROLE_KEYS: Record<FontRole, keyof FontChoices> = {
  interface: "appFont",
  reading: "textFont",
  heading: "headingFont",
  code: "codeFont",
};

/** Built-in choices per role, default first. Few on purpose. */
const BUILT_INS: Record<FontRole, string[]> = {
  interface: [SYSTEM_SANS_FONT],
  reading: [SAME_AS_INTERFACE_FONT, SYSTEM_SANS_FONT, SYSTEM_SERIF_FONT],
  heading: [SYSTEM_SERIF_FONT, SAME_AS_READING_FONT, SAME_AS_INTERFACE_FONT],
  code: [SYSTEM_MONO_FONT],
};

const SERIF_HINTS = /serif|garamond|georgia|times|cambria|baskerville|caslon|palatino|bookman|bodoni|didot|charter|constantia|cochin|lora|merriweather/i;
const MONO_HINTS = /mono|monospaced|code|console|typewriter|courier/i;

export function fontCategory(family: string): Exclude<FontFilter, "all"> {
  if (BUILT_IN_FONTS[family]) return BUILT_IN_FONTS[family].category;
  if (MONO_HINTS.test(family)) return "mono";
  if (/sans/i.test(family)) return "sans";
  if (SERIF_HINTS.test(family)) return "serif";
  return "sans";
}

export function roleKey(role: FontRole): keyof FontChoices {
  return ROLE_KEYS[role];
}

/** The stack a value would render with in this role, given the other settings. */
export function stackForChoice(role: FontRole, value: string, current: FontChoices): string {
  const stacks = resolveFontStacks({ ...current, [ROLE_KEYS[role]]: value });
  return role === "interface" ? stacks.interface : role === "reading" ? stacks.reading : role === "heading" ? stacks.heading : stacks.code;
}

/** Name of the font a "same as" link follows right now. */
function linkedDetail(value: string, current: FontChoices): string | null {
  if (value === SAME_AS_INTERFACE_FONT) return fontLabel(current.appFont);
  if (value === SAME_AS_READING_FONT) {
    return current.textFont === SAME_AS_INTERFACE_FONT ? fontLabel(current.appFont) : fontLabel(current.textFont);
  }
  return null;
}

export function buildFontChoices(options: {
  role: FontRole;
  fonts: SystemFont[];
  recent: string[];
  current: FontChoices;
  canEnumerate: boolean;
}): FontPickerChoice[] {
  const { role, fonts, recent, current, canEnumerate } = options;
  const selected = current[ROLE_KEYS[role]];
  const installed = new Map<string, string>();
  for (const font of fonts) {
    const safe = sanitizeFontFamily(font.family, "");
    if (safe && !isBuiltInFont(safe) && !isLinkedFont(safe)) installed.set(safe.toLocaleLowerCase(), safe);
  }
  const rows: FontPickerChoice[] = [];
  const seen = new Map<FontChoiceGroup, Set<string>>();
  const add = (value: string, group: FontChoiceGroup, isInstalled: boolean) => {
    const key = value.toLocaleLowerCase();
    const groupSeen = seen.get(group) ?? new Set<string>();
    if (groupSeen.has(key)) return;
    groupSeen.add(key);
    seen.set(group, groupSeen);
    const linked = isLinkedFont(value);
    rows.push({
      value,
      label: fontLabel(value),
      stack: stackForChoice(role, value, current),
      detail: linked ? linkedDetail(value, current) : null,
      group,
      category: linked ? fontCategory(linkedDetail(value, current) ?? "") : fontCategory(value),
      installed: isInstalled,
      isDefault: value === ROLE_DEFAULTS[role],
    });
  };

  for (const value of BUILT_INS[role]) add(value, "Built in", true);
  for (const family of recent) {
    const safe = sanitizeFontFamily(family, "");
    if (!safe || isBuiltInFont(safe) || isLinkedFont(safe)) continue;
    const real = installed.get(safe.toLocaleLowerCase());
    // Recent fonts that are no longer installed would only add noise.
    if (canEnumerate && !real) continue;
    add(real ?? safe, "Recently used", true);
  }
  for (const family of installed.values()) add(family, "Installed fonts", true);

  // A saved font that is not installed stays visible, marked as missing.
  if (selected && !isBuiltInFont(selected) && !isLinkedFont(selected)) {
    const known = installed.get(selected.toLocaleLowerCase());
    if (!known) add(selected, "Installed fonts", !canEnumerate);
  }
  return rows;
}

export function filterFontChoices(
  choices: FontPickerChoice[],
  query: string,
  filter: FontFilter
): FontPickerChoice[] {
  const search = query.trim().toLocaleLowerCase();
  return choices.filter((choice) =>
    (filter === "all" || choice.category === filter) &&
    (!search || choice.label.toLocaleLowerCase().includes(search))
  );
}

export function getFontVirtualWindow(
  count: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight = 40,
  overscan = 4
): { start: number; end: number; offsetTop: number; totalHeight: number } {
  const safeCount = Math.max(0, count);
  const safeHeight = Math.max(1, rowHeight);
  const start = Math.min(safeCount, Math.max(0, Math.floor(scrollTop / safeHeight) - overscan));
  const end = Math.min(safeCount, Math.ceil((scrollTop + viewportHeight) / safeHeight) + overscan);
  return { start, end: Math.max(start, end), offsetTop: start * safeHeight, totalHeight: safeCount * safeHeight };
}

export function readRecentFonts(storage: Pick<Storage, "getItem"> | null): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(RECENT_FONTS_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((value): value is string => typeof value === "string")
      .map((value) => sanitizeFontFamily(value, ""))
      .filter(Boolean)
      .slice(0, MAX_RECENT_FONTS);
  } catch {
    return [];
  }
}

export function rememberRecentFont(
  family: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null
): string[] {
  const safe = sanitizeFontFamily(family, "");
  if (!safe || !storage) return readRecentFonts(storage);
  const recent = [safe, ...readRecentFonts(storage).filter((item) => item.toLocaleLowerCase() !== safe.toLocaleLowerCase())]
    .slice(0, MAX_RECENT_FONTS);
  try {
    storage.setItem(RECENT_FONTS_KEY, JSON.stringify(recent));
  } catch {
    // Recent fonts are a convenience; settings persistence remains authoritative.
  }
  return recent;
}
