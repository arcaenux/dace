import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";

/**
 * The word "Research" is no longer used in anything the reader sees or hears.
 * Code names keep it (`ResearchReaderView`, the stored "research" layout,
 * `research-reader-container`), so this looks at text, not identifiers:
 * - JSX text: the word in any form
 * - strings and templates: the capitalised word, or the word inside a sentence
 */
function visibleResearch(fileName: string, code: string): string[] {
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const check = (node: ts.Node, text: string, isJsxText: boolean) => {
    const visible = isJsxText
      ? /\bresearch\b/i.test(text)
      : /\b(Research|RESEARCH)\b/.test(text) || (/\s/.test(text.trim()) && /\bresearch\b/i.test(text));
    if (!visible) return;
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push(`${fileName}:${line + 1}: ${text.trim()}`);
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "className") return;
    let ancestor: ts.Node | undefined = node;
    while (ancestor) {
      if (ts.isCallExpression(ancestor) && ts.isPropertyAccessExpression(ancestor.expression) &&
          ancestor.expression.expression.getText(file) === "console") return;
      ancestor = ancestor.parent;
    }
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "className") return;
    if (ts.isJsxText(node)) check(node, node.text, true);
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) check(node, node.text, false);
    else if (ts.isTemplateExpression(node)) {
      // Join the fixed parts: "Could not delete research note: ${error}".
      check(node, [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" … "), false);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function visibleLegacyNotesCopy(fileName: string, code: string): string[] {
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const isLegacy = (text: string) => /\bKnowledge Desk\b|\bKnowledge Graph\b|\brecords?\b/i.test(text);
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "className") return;
    let ancestor: ts.Node | undefined = node;
    while (ancestor) {
      if (ts.isCallExpression(ancestor) && ts.isPropertyAccessExpression(ancestor.expression) &&
          ancestor.expression.expression.getText(file) === "console") return;
      ancestor = ancestor.parent;
    }
    if (ts.isJsxText(node) && isLegacy(node.text)) found.push(node.text.trim());
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        /\s/.test(node.text) && isLegacy(node.text) && !/\bMock\b/.test(node.text)) {
      found.push(node.text);
    }
    if (ts.isTemplateExpression(node)) {
      const fixedText = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
      if (isLegacy(fixedText)) found.push(fixedText);
    }
    if (ts.isJsxAttribute(node) && ["title", "aria-label", "placeholder", "alt"].includes(node.name.getText(file))) {
      const initializer = node.initializer;
      if (initializer && ts.isStringLiteral(initializer) && isLegacy(initializer.text)) found.push(initializer.text);
      if (initializer && ts.isJsxExpression(initializer) && initializer.expression && ts.isStringLiteral(initializer.expression) && isLegacy(initializer.expression.text)) found.push(initializer.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("1. No visible label, tooltip, message or aria-label says Research", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path))
    .map((path) => `src/${path.replace(/\\/g, "/")}`);
  assert.ok(files.length > 50, "the source folder was not scanned");
  assert.deepEqual(files.flatMap((path) => visibleResearch(path, readFileSync(path, "utf8"))), []);
  assert.doesNotMatch(readFileSync("index.html", "utf8"), /research/i);
});

test("2. The check catches visible text and ignores code names", () => {
  const count = (code: string) => visibleResearch("sample.tsx", code).length;
  assert.equal(count(`<b>Research</b>`), 1);
  assert.equal(count(`<b>your research</b>`), 1);
  assert.equal(count(`<b aria-label="Research Reader" />`), 1);
  assert.equal(count(`notice("Could not delete research note")`), 1);
  assert.equal(count("notice(`Deleted ${n} research notes`)"), 1);
  assert.equal(count(`import { ResearchReaderView } from "../reader/ResearchReaderView";`), 0);
  assert.equal(count(`setMode("research"); const id = "reader:layout-research";`), 0);
  assert.equal(count(`<div className="a research-reader-container b" />`), 0);
});

test("3. Reader layouts are Read, Study and Write, with their saved values unchanged", () => {
  const toolbar = readFileSync("src/reader/ReaderToolbar.tsx", "utf8");
  for (const [value, label] of [["reading", "Read"], ["research", "Study"], ["writing", "Write"]]) {
    assert.ok(toolbar.includes(`data-reader-mode="${value}"`), value);
    assert.ok(toolbar.includes(`<span>${label}</span>`), label);
    assert.ok(toolbar.includes(`title="${label} layout (`), `${label} tooltip`);
  }
  assert.match(readFileSync("src/reader/readerLayout.ts", "utf8"), /"reading" \| "research" \| "writing"/);
});

test("4. Workspace labels and note copy do not expose the old names", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path))
    .map((path) => `src/${path.replace(/\\/g, "/")}`);
  assert.deepEqual(files.flatMap((path) => visibleLegacyNotesCopy(path, readFileSync(path, "utf8"))), []);
});
