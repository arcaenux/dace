import test from "node:test";
import assert from "node:assert/strict";
import {
  cloneDefaultSettings,
  normalizeSettings,
  settingsEqual,
} from "../src/settings/settingsSchema.ts";
import { EXTRA_MANIFESTS } from "../src/extras/registry.ts";

test("1. Default settings contain only meaningful, valid values", () => {
  const settings = cloneDefaultSettings();
  assert.equal(settings.general.startupBehavior, "remember-last");
  assert.equal(settings.appearance.colorMode, "light");
  assert.equal(settings.appearance.textScale, 1);
  assert.equal(settings.appearance.density, "comfortable");
  assert.equal(settings.appearance.appFont, "System Sans");
  assert.equal(settings.appearance.textFont, "same-as-interface");
  assert.equal(settings.appearance.headingFont, "System Serif");
  assert.equal(settings.appearance.codeFont, "System Monospace");
  assert.equal(settings.workspace.readerDefaultMode, "research");
  assert.equal(settings.editor.autosaveDelayMs, 1200);
  assert.equal(settings.documents.defaultBackupDirectory, null);
  assert.equal(settings.knowledge.linkSuggestions, "suggest");
  assert.equal(settings.knowledge.knownIdeasInReader, false);
});

test("knowledge link settings normalize invalid values independently", () => {
  const normalized = normalizeSettings({ knowledge: { linkSuggestions: "guess", knownIdeasInReader: true } });
  assert.equal(normalized.knowledge.linkSuggestions, "suggest");
  assert.equal(normalized.knowledge.knownIdeasInReader, true);
});

test("2. Invalid values fall back individually without discarding valid settings", () => {
  const normalized = normalizeSettings({
    general: { startupBehavior: "explode", defaultActivity: "reader", confirmDestructiveActions: false },
    appearance: { colorMode: "neon", density: "dull", textScale: 4, reducedMotion: true },
    editor: { autosaveDelayMs: 1 },
  });

  assert.equal(normalized.general.startupBehavior, "remember-last");
  assert.equal(normalized.general.defaultActivity, "reader");
  assert.equal(normalized.general.confirmDestructiveActions, false);
  assert.equal(normalized.appearance.colorMode, "light");
  assert.equal(normalized.appearance.density, "comfortable");
  assert.equal(normalized.appearance.textScale, 1.25);
  assert.equal(normalized.appearance.reducedMotion, true);
  assert.equal(normalized.editor.autosaveDelayMs, 300);
});

test("3. Out-of-range numeric preferences are clamped", () => {
  const normalized = normalizeSettings({
    appearance: { textScale: -3 },
    workspace: { readerSplitRatio: 99 },
    editor: { autosaveDelayMs: 999999 },
  });

  assert.equal(normalized.appearance.textScale, 0.85);
  assert.equal(normalized.workspace.readerSplitRatio, 0.76);
  assert.equal(normalized.editor.autosaveDelayMs, 5000);
});

test("4. Blank paths are normalised to null", () => {
  const normalized = normalizeSettings({
    documents: { defaultBackupDirectory: "   " },
  });
  assert.equal(normalized.documents.defaultBackupDirectory, null);
});

test("5. Equality compares the full settings tree", () => {
  const a = cloneDefaultSettings();
  const b = cloneDefaultSettings();
  assert.equal(settingsEqual(a, b), true);
  b.appearance.reducedMotion = true;
  assert.equal(settingsEqual(a, b), false);
});

test("6. Device font preferences are retained and sanitised", () => {
  const chosen = normalizeSettings({
    appearance: { appFont: "  Segoe UI  ", textFont: "Georgia" },
  });
  assert.equal(chosen.appearance.appFont, "Segoe UI");
  assert.equal(chosen.appearance.textFont, "Georgia");

  const oldFontSettings = normalizeSettings({ appearance: { appFont: "Aptos", textFont: "Cambria" } });
  assert.equal(oldFontSettings.appearance.appFont, "Aptos");
  assert.equal(oldFontSettings.appearance.textFont, "Cambria");
  assert.equal(oldFontSettings.appearance.headingFont, "System Serif");
  assert.equal(oldFontSettings.appearance.codeFont, "System Monospace");

  const unsafe = normalizeSettings({
    appearance: { appFont: 'Inter"; color: red', textFont: "   " },
  });
  assert.equal(unsafe.appearance.appFont, "Inter color red");
  assert.equal(unsafe.appearance.textFont, "same-as-interface");
});

test("6b. Unbundled legacy font defaults move to system choices once", () => {
  const legacy = normalizeSettings({ appearance: { appFont: "Inter", textFont: "Inter", headingFont: "EB Garamond" } });
  assert.equal(legacy.appearance.appFont, "System Sans");
  assert.equal(legacy.appearance.textFont, "same-as-interface");
  assert.equal(legacy.appearance.headingFont, "System Serif");
  assert.equal(legacy.appearance.fontScheme, 2);
  // Once migrated, choosing Inter on purpose sticks.
  const chosen = normalizeSettings({ appearance: { ...legacy.appearance, appFont: "Inter", headingFont: "same-as-reading" } });
  assert.equal(chosen.appearance.appFont, "Inter");
  assert.equal(chosen.appearance.headingFont, "same-as-reading");
});

test("7. Older extras remain enabled when used and daily review defaults on", () => {
  const legacyTerminal = normalizeSettings({ general: { lastActiveActivity: "terminal" } });
  assert.equal(legacyTerminal.extras.terminal, true);
  assert.equal(legacyTerminal.general.lastActiveActivity, "terminal");

  const legacySideBrowser = normalizeSettings({}, true);
  assert.equal(legacySideBrowser.extras.sideBrowser, true);
  assert.equal(normalizeSettings({}, false, true).extras.speedRead, true);
  assert.deepEqual(normalizeSettings(null).extras, { terminal: false, sideBrowser: false, speedRead: false, dailyReview: true, reviewImportantHighlights: true, relatedByMeaning: false });
  assert.equal(normalizeSettings({ extras: { dailyReview: false, reviewImportantHighlights: false } }).extras.dailyReview, false);
  assert.equal(normalizeSettings({ extras: { reviewImportantHighlights: false } }).extras.reviewImportantHighlights, false);
  assert.equal(normalizeSettings({}).extras.speedRead, false);

  const explicitOff = normalizeSettings({
    general: { lastActiveActivity: "terminal" },
    extras: { terminal: false },
  });
  assert.equal(explicitOff.extras.terminal, false);
});

test("8. Each built-in extra declares commands, note blocks, views and settings", () => {
  assert.deepEqual(EXTRA_MANIFESTS.map((extra) => extra.id), ["terminal", "sideBrowser", "speedRead", "dailyReview"]);
  for (const extra of EXTRA_MANIFESTS) {
    assert.ok(Array.isArray(extra.commands));
    assert.ok(Array.isArray(extra.noteBlocks));
    assert.ok(Array.isArray(extra.views));
    assert.ok(Array.isArray(extra.settings));
  }
});

test("meaning search status reads as one plain sentence", async () => {
  const { describeSemanticStatus } = await import("../src/settings/semanticApi.ts");
  const base = { active: false, paused: false, linkingEnabled: true, modelReady: true, phase: "idle", message: "", processed: 0, total: 0 };
  assert.equal(describeSemanticStatus({ ...base, active: true, message: "Indexing notes", processed: 3, total: 10 }), "Indexing notes · 3 of 10");
  assert.match(describeSemanticStatus({ ...base, paused: true }), /paused/i);
  assert.equal(describeSemanticStatus({ ...base, modelReady: false }), "The model is not downloaded.");
  assert.match(describeSemanticStatus({ ...base, phase: "error", message: "Disk full" }), /Disk full/);
  assert.match(describeSemanticStatus(null), /Checking/);
});
