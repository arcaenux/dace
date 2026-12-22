import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("1. Typography tokens expose four device font roles with the Dace defaults", () => {
  const tokensCss = fs.readFileSync(path.resolve("src/styles/tokens.css"), "utf-8");

  assert.ok(tokensCss.includes("--dace-interface-font"));
  assert.ok(tokensCss.includes("--dace-reading-font"));
  assert.ok(tokensCss.includes("--dace-heading-font"));
  assert.ok(tokensCss.includes("--dace-code-font"));
  assert.match(tokensCss, /--font-weight-display:\s*300/, "display weight must stay editorial light (300)");

  // Exactly four font tokens, one per Appearance setting; no aliases.
  assert.ok(tokensCss.includes("--font-interface: var(--dace-interface-font"));
  assert.ok(tokensCss.includes("--font-reading: var(--dace-reading-font"));
  assert.ok(tokensCss.includes("--font-display: var(--dace-heading-font"));
  assert.ok(tokensCss.includes("--font-mono: var(--dace-code-font"));
  const defined = [...tokensCss.matchAll(/^\s*(--font-(?!size|weight)[a-z-]+)\s*:/gm)].map((m) => m[1]).sort();
  assert.deepEqual(defined, ["--font-display", "--font-interface", "--font-mono", "--font-reading"]);

  assert.ok(tokensCss.includes("--letter-spacing-editorial:"));
  assert.ok(tokensCss.includes("--letter-spacing-quote:"));
});

test("2. No bundled webfonts or external font CDNs remain", () => {
  assert.strictEqual(fs.existsSync(path.resolve("src/styles/fonts.css")), false);
  assert.strictEqual(fs.existsSync(path.resolve("src/assets/fonts")), false);
  assert.strictEqual(fs.existsSync(path.resolve("public/fonts")), false);

  const packageJson = fs.readFileSync(path.resolve("package.json"), "utf-8");
  assert.strictEqual(packageJson.includes("@fontsource"), false);
  assert.strictEqual(packageJson.includes("googleapis.com"), false);
  assert.strictEqual(packageJson.includes("cdnjs.cloudflare.com"), false);

  const stylesDir = path.resolve("src/styles");
  for (const file of fs.readdirSync(stylesDir).filter((name) => name.endsWith(".css"))) {
    const css = fs.readFileSync(path.join(stylesDir, file), "utf-8");
    assert.strictEqual(css.includes("@font-face"), false, `${file} must not declare @font-face`);
    assert.strictEqual(css.includes("@import \"@fontsource"), false, `${file} must not import webfonts`);
    assert.strictEqual(css.includes("fonts.googleapis.com"), false);
    assert.strictEqual(css.includes("cdnjs.cloudflare.com"), false);
  }
});

test("3. Stylesheets use one of the four font tokens instead of naming a font", () => {
  const stylesDir = path.resolve("src/styles");
  for (const file of fs.readdirSync(stylesDir).filter((name) => name.endsWith(".css"))) {
    const css = fs.readFileSync(path.join(stylesDir, file), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const declarations = [...css.matchAll(/font-family\s*:\s*([^;}]+)/gi)];
    for (const declaration of declarations) {
      const value = declaration[1].replace(/\s*!important\s*$/, "").trim();
      assert.match(value, /^var\(--font-(interface|reading|display|mono)\)$/, `${file}: ${value} must be a font role token`);
    }
  }
});

test("3b. Small interface text never follows the title or reading font", () => {
  // Those settings change titles and note text only; file names, list
  // titles, search results and empty states stay in the Interface font.
  const checks: Array<[string, string]> = [
    ["documents.css", ".search-everything-result-title"],
    ["attachments.css", ".attachment-filename"],
    ["cinematic-overlays.css", ".dace-app .command-empty"],
    ["cinematic.css", ".rail-brand-name"],
  ];
  for (const [file, selector] of checks) {
    const css = fs.readFileSync(path.resolve("src/styles", file), "utf-8");
    const start = css.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${selector} exists in ${file}`);
    const body = css.slice(start, css.indexOf("}", start));
    assert.match(body, /font-family:\s*var\(--font-interface\)/, `${selector} uses the Interface font`);
  }
});

test("4. Settings apply all selected device font roles to the document", () => {
  const context = fs.readFileSync(path.resolve("src/settings/SettingsContext.tsx"), "utf-8");
  assert.ok(context.includes('setProperty("--dace-interface-font"'));
  assert.ok(context.includes('setProperty("--dace-reading-font"'));
  assert.ok(context.includes('"--dace-heading-font"'));
  assert.ok(context.includes('"--dace-code-font"'));
  assert.ok(context.includes("resolveFontStacks(settings.appearance)"), "one resolver for every role");

  const view = fs.readFileSync(path.resolve("src/settings/SettingsView.tsx"), "utf-8");
  assert.ok(view.includes("listSystemFonts()"), "settings must load installed device fonts");
  assert.ok(view.includes('label="Interface"'));
  assert.ok(view.includes('label="Notes and documents"'));
  assert.ok(view.includes('label="Titles and headings"'));
  assert.ok(view.includes('label="Code"'));
});

test("5. Knowledge Graph canvas follows the selected app font", () => {
  const code = fs.readFileSync(path.resolve("src/graph/KnowledgeGraphView.tsx"), "utf-8");
  assert.ok(code.includes("resolveFontStacks(settings.appearance)"));
  assert.ok(code.includes("fontStacks.interface"));
  assert.ok(code.includes("fontStacks.code"));
  assert.strictEqual(code.includes("Space Grotesk"), false);
  assert.strictEqual(code.includes("IBM Plex Mono"), false);
});

test("6. Terminal uses the selected Code font role", () => {
  const code = fs.readFileSync(path.resolve("src/extras/terminal/TerminalView.tsx"), "utf-8");
  assert.ok(code.includes("codeFontStack(settings.appearance.codeFont)"));
  assert.strictEqual(code.includes("IBM Plex Mono"), false);
});
