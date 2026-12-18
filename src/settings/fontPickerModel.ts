import {
  DEFAULT_APP_FONT,
  DEFAULT_CODE_FONT,
  DEFAULT_HEADING_FONT,
  DEFAULT_TEXT_FONT,
  SAME_AS_READING_FONT,
  sanitizeFontFamily,
  type SystemFont,
} from "./fonts.ts";

export type FontFilter = "all" | "serif" | "sans" | "mono";
export type FontRole = "interface" | "reading" | "heading" | "code";
export type FontChoiceGroup = "Recently used" | "Dace defaults" | "All fonts";

export interface FontPickerChoice {
  value: string;
  family: string;
  label: string;
  group: FontChoiceGroup;
  category: Exclude<FontFilter, "all">;
  installed: boolean;
}

export const RECENT_FONTS_KEY = "dace.font-picker.recent.v1";
export const FONT_PREVIEW_SENTENCE = "The quick brown fox jumps over the lazy dog.";
const MAX_RECENT_FONTS = 8;

const DEFAULTS: Record<FontRole, string> = {
  interface: DEFAULT_APP_FONT,
  reading: DEFAULT_TEXT_FONT,
  heading: DEFAULT_HEADING_FONT,
  code: DEFAULT_CODE_FONT,
};

const SERIF_HINTS = /serif|garamond|georgia|times|cambria|baskerville|caslon|palatino|bookman|bodoni|didot|charter|constantia|cochin|lora|merriweather/i;
const MONO_HINTS = /mono|monospaced|code|console|typewriter|courier/i;

export function fontCategory(family: string): Exclude<FontFilter, "all"> {
  if (MONO_HINTS.test(family)) return "mono";
  if (SERIF_HINTS.test(family)) return "serif";
  return "sans";
}

function systemChoice(value: string, group: FontChoiceGroup, installedNames: Set<string>): FontPickerChoice {
  const isSystemMono = value === DEFAULT_CODE_FONT;
  const isSameAsReading = value === SAME_AS_READING_FONT;
  return {
    value,
    family: isSystemMono ? DEFAULT_CODE_FONT : value,
    label: isSameAsReading ? "Same as Reading" : value,
    group,
    category: isSystemMono ? "mono" : fontCategory(value),
    installed: isSystemMono || isSameAsReading || installedNames.has(value.toLocaleLowerCase()),
  };
}

export function buildFontChoices(options: {
  role: FontRole;
  fonts: SystemFont[];
  recent: string[];
  selected: string;
  readingFont: string;
  canEnumerate: boolean;
}): FontPickerChoice[] {
  const { role, fonts, recent, selected, readingFont, canEnumerate } = options;
  const installed = new Map<string, string>();
  for (const font of fonts) {
    const safe = sanitizeFontFamily(font.family);
    if (safe) installed.set(safe.toLocaleLowerCase(), safe);
  }
  const allNames = new Set(installed.keys());
  const defaults = [DEFAULTS[role]];
  if (role === "heading") defaults.push(SAME_AS_READING_FONT);
  const rows: FontPickerChoice[] = [];
  const seenByGroup = new Map<FontChoiceGroup, Set<string>>();
  const add = (value: string, group: FontChoiceGroup, familyOverride?: string) => {
    const specialMono = value === DEFAULT_CODE_FONT;
    const specialSame = value === SAME_AS_READING_FONT;
    const family = specialSame
      ? sanitizeFontFamily(readingFont, DEFAULT_TEXT_FONT)
      : specialMono
        ? DEFAULT_CODE_FONT
        : installed.get(sanitizeFontFamily(value).toLocaleLowerCase()) ?? sanitizeFontFamily(familyOverride ?? value);
    const key = specialSame ? value : family.toLocaleLowerCase();
    let seen = seenByGroup.get(group);
    if (!seen) {
      seen = new Set<string>();
      seenByGroup.set(group, seen);
    }
    if (seen.has(key)) return;
    seen.add(key);
    const choice = systemChoice(value, group, allNames);
    rows.push({
      ...choice,
      family,
      category: fontCategory(family),
      installed: specialSame || specialMono || !canEnumerate || allNames.has(family.toLocaleLowerCase()),
      label: specialSame ? "Same as Reading" : family,
    });
  };

  for (const family of recent) add(family, "Recently used");
  for (const family of defaults) add(family, "Dace defaults", family === SAME_AS_READING_FONT ? readingFont : undefined);
  for (const family of installed.values()) add(family, "All fonts");

  if (selected && selected !== SAME_AS_READING_FONT && selected !== DEFAULT_CODE_FONT) {
    const normalized = sanitizeFontFamily(selected);
    const selectedIsInstalled = allNames.has(normalized.toLocaleLowerCase());
    if (!rows.some((row) => row.group === "All fonts" && row.family.toLocaleLowerCase() === normalized.toLocaleLowerCase())) {
      add(normalized, "All fonts");
      const row = rows.find((item) => item.group === "All fonts" && item.family.toLocaleLowerCase() === normalized.toLocaleLowerCase());
      if (row) row.installed = !canEnumerate || selectedIsInstalled;
    }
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
