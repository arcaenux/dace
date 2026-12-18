import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  altDigitActivity,
  isAppShortcutInTerminal,
  isBrowserEngineKey,
} from "../src/core/keyRules.ts";
import { ACTIVITY_NAMES, railScale } from "../src/workspace/workspaceNavigation.ts";

const key = (k: string, o: Partial<KeyboardEvent> = {}) =>
  ({ key: k, code: "", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o }) as KeyboardEvent;

test("1. Browser-engine keys that would reload, find or search are claimed", () => {
  for (const k of ["F5", "F7", "F3"]) assert.ok(isBrowserEngineKey(key(k), "workspace"), k);
  for (const k of ["r", "f", "g", "h", "j"]) {
    assert.ok(isBrowserEngineKey(key(k, { ctrlKey: true }), "knowledge-desk"), `Ctrl+${k}`);
  }
  // Ctrl+P is now an app shortcut for quick open (and still blocks print there).
  assert.ok(!isBrowserEngineKey(key("p", { ctrlKey: true }), "workspace"));
  // Ctrl+Shift+R hard-reloads everywhere except the Reader, where it is Speed Read.
  assert.ok(isBrowserEngineKey(key("R", { ctrlKey: true, shiftKey: true }), "workspace"));
  assert.ok(!isBrowserEngineKey(key("R", { ctrlKey: true, shiftKey: true }), "reader"));
  // App shortcuts are left alone.
  for (const k of ["k", "n", "o", "s", "b", "p"]) {
    assert.ok(!isBrowserEngineKey(key(k, { ctrlKey: true }), "workspace"), `Ctrl+${k}`);
  }
  assert.ok(!isBrowserEngineKey(key("F", { ctrlKey: true, shiftKey: true }), "workspace"));
});

test("2. Alt+1…6 use the physical key, so non-QWERTY layouts work", () => {
  assert.equal(altDigitActivity(key("&", { altKey: true, code: "Digit1" })), "workspace");
  assert.equal(altDigitActivity(key("6", { altKey: true, code: "Digit6" })), "settings");
  assert.equal(altDigitActivity(key("4", { altKey: true })), "knowledge-desk");
  assert.equal(altDigitActivity(key("3", { altKey: true })), "reader");
  assert.equal(altDigitActivity(key("7", { altKey: true, code: "Digit7" })), null);
  assert.equal(altDigitActivity(key("1", { altKey: true, shiftKey: true, code: "Digit1" })), null);
  assert.equal(altDigitActivity(key("1", { code: "Digit1" })), null);
});

test("3. The terminal hands app-only shortcuts back and keeps shell keys", () => {
  assert.ok(isAppShortcutInTerminal(key("F11")));
  assert.ok(isAppShortcutInTerminal(key("2", { altKey: true, code: "Digit2" })));
  for (const k of ["P", "A", "L", "F"]) {
    assert.ok(isAppShortcutInTerminal(key(k, { ctrlKey: true, shiftKey: true })), `Ctrl+Shift+${k}`);
  }
  for (const k of ["k", "r", "b", "n", "o", "s", "c"]) {
    assert.ok(!isAppShortcutInTerminal(key(k, { ctrlKey: true })), `Ctrl+${k} stays with the shell`);
  }
  assert.ok(!isAppShortcutInTerminal(key("C", { ctrlKey: true, shiftKey: true })), "terminal copy");
  assert.ok(!isAppShortcutInTerminal(key("V", { ctrlKey: true, shiftKey: true })), "terminal paste");
});

test("4. The navigation rail fits short windows", () => {
  assert.equal(railScale(800), 1);
  assert.equal(railScale(0), 1);
  const short = railScale(552); // 960×600 window
  assert.ok(short < 1);
  assert.ok(528 * short + 16 <= 552 - 84, "lowest icon clears the footer buttons");
  assert.ok(railScale(200) >= 0.6);
});

test("5. Every workspace has one display name, and Home is called Home", () => {
  assert.equal(ACTIVITY_NAMES.workspace, "Home");
  const rail = readFileSync("src/workspace/WorkspaceRail.tsx", "utf8");
  assert.match(rail, /id: "workspace", label: "Home"/);
  const settings = readFileSync("src/settings/SettingsView.tsx", "utf8");
  assert.match(settings, /ACTIVITY_NAMES\[settings\.general\.lastActiveActivity\]/);
  const graph = readFileSync("src/graph/KnowledgeGraphView.tsx", "utf8");
  assert.doesNotMatch(graph, /Concept|Cosmos/);
});

test("6. Shortcuts keep working in Focus Space", () => {
  const shell = readFileSync("src/workspace/WorkspaceShell.tsx", "utf8");
  assert.match(shell, /open=\{isAssistantOpen\}/, "side browser is allowed in Focus Space");
  const hook = readFileSync("src/core/useKeyboardShortcuts.ts", "utf8");
  const deps = hook.slice(hook.lastIndexOf("}, ["));
  assert.match(deps, /onToggleAssistant/, "Ctrl+Shift+A handler is not stale");
  const focus = readFileSync("src/focus/FocusSpaceContext.tsx", "utf8");
  assert.match(focus, /onResized/, "leaving native full screen is noticed");
});
