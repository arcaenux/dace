import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CODE_FONT,
  FONT_FALLBACKS,
  SAME_AS_INTERFACE_FONT,
  SAME_AS_READING_FONT,
  SYSTEM_SANS_FONT,
  SYSTEM_SERIF_FONT,
  codeFontStack,
  fontLabel,
  fontStack,
  resolveFontStacks,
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

const installedFonts = ["Aptos", "Cascadia Mono", "Garamond", "Inter", "Noto Serif"].map((family) => ({
  family,
  style: null,
  source: "test",
  path: null,
}));

const defaults = { appFont: SYSTEM_SANS_FONT, textFont: SAME_AS_INTERFACE_FONT, headingFont: SYSTEM_SERIF_FONT, codeFont: DEFAULT_CODE_FONT };

test("four font roles normalize with a backward-compatible settings conversion", async () => {
  const { normalizeSettings } = await import("../src/settings/settingsSchema.ts");
  const settings = normalizeSettings({ appearance: { appFont: "Aptos", textFont: "Georgia" } });
  assert.equal(settings.appearance.appFont, "Aptos");
  assert.equal(settings.appearance.textFont, "Georgia");
  assert.equal(settings.appearance.headingFont, SYSTEM_SERIF_FONT);
  assert.equal(settings.appearance.codeFont, DEFAULT_CODE_FONT);
  assert.equal(normalizeSettings({ appearance: { headingFont: SAME_AS_READING_FONT } }).appearance.headingFont, SAME_AS_READING_FONT);
});

test("built-in choices render exactly the system stacks their names promise", () => {
  assert.equal(sanitizeFontFamily("Nice Font; color:red"), "Nice Font colorred");
  assert.match(fontStack("Nice Font; color:red", "serif"), /^"Nice Font colorred",/);
  assert.equal(fontStack(SYSTEM_SANS_FONT), FONT_FALLBACKS.sans);
  assert.equal(fontStack(SYSTEM_SERIF_FONT, "sans"), FONT_FALLBACKS.serif);
  assert.equal(codeFontStack(DEFAULT_CODE_FONT), FONT_FALLBACKS.mono);
  assert.match(codeFontStack("Cascadia Mono"), /^"Cascadia Mono",/);
  assert.equal(fontLabel(SYSTEM_SANS_FONT), "System sans-serif");
});

test("same-as links follow the setting they name, so one change is enough", () => {
  const stacks = resolveFontStacks({ ...defaults, appFont: "Aptos", headingFont: SAME_AS_READING_FONT });
  assert.match(stacks.interface, /^"Aptos",/);
  assert.equal(stacks.reading, stacks.interface);
  assert.equal(stacks.heading, stacks.interface);
  const split = resolveFontStacks({ ...defaults, appFont: "Aptos", textFont: "Noto Serif" });
  assert.match(split.reading, /^"Noto Serif",/);
  assert.equal(split.heading, FONT_FALLBACKS.serif);
});

test("picker lists built-ins first, with the default marked and links explained", () => {
  const choices = buildFontChoices({
    role: "heading",
    fonts: installedFonts,
    recent: ["Garamond", "Gone Font", SYSTEM_SERIF_FONT],
    current: { ...defaults, appFont: "Aptos" },
    canEnumerate: true,
  });
  const builtIn = choices.filter((choice) => choice.group === "Built in");
  assert.deepEqual(builtIn.map((choice) => choice.value), [SYSTEM_SERIF_FONT, SAME_AS_READING_FONT, SAME_AS_INTERFACE_FONT]);
  assert.equal(builtIn[0].isDefault, true);
  assert.equal(builtIn[1].detail, "Aptos", "Same as notes shows the font it follows");
  assert.match(builtIn[1].stack, /^"Aptos",/);
  const recent = choices.filter((choice) => choice.group === "Recently used").map((choice) => choice.value);
  assert.deepEqual(recent, ["Garamond"], "recent skips built-ins and fonts no longer installed");
});

test("search and serif, sans and mono filters narrow the displayed choices", () => {
  const choices = buildFontChoices({ role: "heading", fonts: installedFonts, recent: [], current: defaults, canEnumerate: true });
  assert.deepEqual(filterFontChoices(choices, "gar", "all").map((item) => item.label), ["Garamond"]);
  assert.ok(filterFontChoices(choices, "", "serif").every((choice) => choice.category === "serif"));
  assert.ok(filterFontChoices(choices, "", "sans").some((choice) => choice.value === "Inter"));
  assert.ok(filterFontChoices(choices, "", "mono").some((choice) => choice.value === "Cascadia Mono"));
});

test("uninstalled saved fonts stay visible with an explicit missing state", () => {
  const choice = buildFontChoices({
    role: "heading",
    fonts: installedFonts,
    recent: [],
    current: { ...defaults, headingFont: "Old Garamond" },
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
