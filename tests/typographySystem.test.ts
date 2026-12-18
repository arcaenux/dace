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
  assert.ok(tokensCss.includes("--font-code: var(--dace-code-font, monospace)"));
  assert.match(tokensCss, /--font-weight-display:\s*300/, "display weight must stay editorial light (300)");

  assert.ok(tokensCss.includes("--font-interface: var(--font-app)"));
  assert.ok(tokensCss.includes("--font-sans: var(--font-app)"));
  assert.ok(tokensCss.includes("--font-display: var(--dace-heading-font, serif)"));
  assert.ok(tokensCss.includes("--font-editorial: var(--font-text)"));
  assert.ok(tokensCss.includes("--font-quotation: var(--font-display)"));
  assert.ok(tokensCss.includes("--font-label: var(--font-app)"));
  assert.ok(tokensCss.includes("--font-mono: var(--font-code)"));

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

test("3. Stylesheets use font role variables instead of naming a font", () => {
  const stylesDir = path.resolve("src/styles");
  for (const file of fs.readdirSync(stylesDir).filter((name) => name.endsWith(".css"))) {
    const css = fs.readFileSync(path.join(stylesDir, file), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
    const declarations = [...css.matchAll(/font-family\s*:\s*([^;}]+)/gi)];
    for (const declaration of declarations) {
      assert.match(declaration[1].trim(), /^var\(/, `${file} must use a typography role token`);
    }
  }
});

test("4. Settings apply all selected device font roles to the document", () => {
  const context = fs.readFileSync(path.resolve("src/settings/SettingsContext.tsx"), "utf-8");
  assert.ok(context.includes('setProperty("--dace-interface-font"'));
  assert.ok(context.includes('setProperty("--dace-reading-font"'));
  assert.ok(context.includes('"--dace-heading-font"'));
  assert.ok(context.includes('"--dace-code-font"'));
  assert.ok(context.includes("settings.appearance.appFont"));
  assert.ok(context.includes("settings.appearance.textFont"));
  assert.ok(context.includes("settings.appearance.headingFont"));
  assert.ok(context.includes("settings.appearance.codeFont"));

  const view = fs.readFileSync(path.resolve("src/settings/SettingsView.tsx"), "utf-8");
  assert.ok(view.includes("listSystemFonts()"), "settings must load installed device fonts");
  assert.ok(view.includes('label="Interface"'));
  assert.ok(view.includes('label="Reading"'));
  assert.ok(view.includes('label="Headings"'));
  assert.ok(view.includes('label="Code"'));
});

test("5. Knowledge Graph canvas follows the selected app font", () => {
  const code = fs.readFileSync(path.resolve("src/graph/KnowledgeGraphView.tsx"), "utf-8");
  assert.ok(code.includes('fontStack(settings.appearance.appFont, "app")'));
  assert.ok(code.includes("readFontStack(\"--font-mono\""));
  assert.strictEqual(code.includes("Space Grotesk"), false);
  assert.strictEqual(code.includes("IBM Plex Mono"), false);
});

test("6. Terminal uses the selected Code font role", () => {
  const code = fs.readFileSync(path.resolve("src/extras/terminal/TerminalView.tsx"), "utf-8");
  assert.ok(code.includes("codeFontStack(settings.appearance.codeFont)"));
  assert.strictEqual(code.includes("IBM Plex Mono"), false);
});
