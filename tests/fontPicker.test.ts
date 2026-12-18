import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CODE_FONT,
  FONT_FALLBACKS,
  SAME_AS_READING_FONT,
  codeFontStack,
  fontStack,
  headingFontStack,
  sanitizeFontFamily,
} from "../src/settings/fonts.ts";
import {
  buildFontChoices,
  filterFontChoices,
  getFontVirtualWindow,
  readRecentFonts,
  rememberRecentFont,
  RECENT_FONTS_KEY,
} from "../src/settings/fontPickerModel.ts";

const installedFonts = ["Aptos", "Cascadia Mono", "EB Garamond", "Garamond", "Inter", "Noto Serif"].map((family) => ({
  family,
  style: null,
  source: "test",
  path: null,
}));

test("four font roles normalize with a backward-compatible settings conversion", async () => {
  const { normalizeSettings } = await import("../src/settings/settingsSchema.ts");
  const settings = normalizeSettings({ appearance: { appFont: "Aptos", textFont: "Georgia" } });
  assert.equal(settings.appearance.appFont, "Aptos");
  assert.equal(settings.appearance.textFont, "Georgia");
  assert.equal(settings.appearance.headingFont, "EB Garamond");
  assert.equal(settings.appearance.codeFont, DEFAULT_CODE_FONT);
  assert.equal(normalizeSettings({ appearance: { headingFont: SAME_AS_READING_FONT } }).appearance.headingFont, SAME_AS_READING_FONT);
});

test("font stacks sanitize selected family names and fall back by role", () => {
  assert.equal(sanitizeFontFamily('Nice Font; color:red'), "Nice Font colorred");
  assert.match(fontStack('Nice Font; color:red', "display"), /^"Nice Font colorred",/);
  assert.equal(codeFontStack(DEFAULT_CODE_FONT), FONT_FALLBACKS.mono);
  assert.match(codeFontStack("Cascadia Mono"), /^"Cascadia Mono",/);
  assert.match(headingFontStack(SAME_AS_READING_FONT, "Aptos"), /^"Aptos",/);
});

test("picker choices show recent fonts, Dace defaults and Same as Reading", () => {
  const choices = buildFontChoices({
    role: "heading",
    fonts: installedFonts,
    recent: ["Garamond"],
    selected: SAME_AS_READING_FONT,
    readingFont: "Aptos",
    canEnumerate: true,
  });
  assert.ok(choices.some((choice) => choice.group === "Recently used" && choice.family === "Garamond"));
  assert.ok(choices.some((choice) => choice.group === "Dace defaults" && choice.family === "EB Garamond"));
  assert.ok(choices.some((choice) => choice.value === SAME_AS_READING_FONT && choice.family === "Aptos"));
});

test("search and serif, sans and mono filters narrow the displayed choices", () => {
  const choices = buildFontChoices({
    role: "heading",
    fonts: installedFonts,
    recent: [],
    selected: "Garamond",
    readingFont: "Inter",
    canEnumerate: true,
  });
  assert.deepEqual([...new Set(filterFontChoices(choices, "gar", "all").map((item) => item.family.toLowerCase()))].sort(), ["eb garamond", "garamond"]);
  assert.ok(filterFontChoices(choices, "", "serif").every((choice) => choice.category === "serif"));
  assert.ok(filterFontChoices(choices, "", "sans").some((choice) => choice.family === "Inter"));
  assert.ok(filterFontChoices(choices, "", "mono").some((choice) => choice.family === "Cascadia Mono"));
});

test("uninstalled saved fonts stay visible with an explicit missing state", () => {
  const choice = buildFontChoices({
    role: "heading",
    fonts: installedFonts,
    recent: [],
    selected: "Old Garamond",
    readingFont: "Inter",
    canEnumerate: true,
  }).find((item) => item.value === "Old Garamond");
  assert.ok(choice);
  assert.equal(choice.installed, false);
  assert.equal(choice.category, "serif");
});

test("font picker virtualization limits rendered rows and preserves scroll offsets", () => {
  const window = getFontVirtualWindow(2500, 20_000, 266);
  assert.ok(window.end - window.start < 30);
  assert.equal(window.offsetTop, window.start * 40);
  assert.equal(window.totalHeight, 100_000);
});

test("recent fonts are sanitized, de-duplicated and bounded", () => {
  const values = new Map<string, string>([[RECENT_FONTS_KEY, JSON.stringify(["Inter", 'Bad; color:red', "Georgia"])] ]);
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  assert.deepEqual(readRecentFonts(storage), ["Inter", "Bad colorred", "Georgia"]);
  const updated = rememberRecentFont("Georgia", storage);
  assert.deepEqual(updated.slice(0, 3), ["Georgia", "Inter", "Bad colorred"]);
  assert.equal(updated.length <= 8, true);
});
