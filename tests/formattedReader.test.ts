import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseInline, parseMarkdownBlocks } from "../src/reader/markdownBlocks.ts";
import { normalizeSpeedText } from "../src/reader/speedRead.ts";
import { allowsNativeContextMenu } from "../src/core/keyRules.ts";

test("converted PowerPoint text becomes headings, lists, tables and notes", () => {
  const slides = [
    "# Slide 1: Photosynthesis",
    "",
    "- Light reactions",
    "  - happen in thylakoids",
    "",
    "Speaker notes:",
    "> Remind them about the quiz.",
    "",
    "# Slide 2: Data",
    "",
    "| Plant | Rate |",
    "| --- | --- |",
    "| Fern | 4.2 |",
    String.raw`| A\|B | 9 |`,
  ].join("\n");
  assert.deepEqual(parseMarkdownBlocks(slides), [
    { kind: "heading", level: 1, text: "Slide 1: Photosynthesis" },
    {
      kind: "list",
      ordered: false,
      items: [
        { level: 0, text: "Light reactions" },
        { level: 1, text: "happen in thylakoids" },
      ],
    },
    { kind: "paragraph", text: "Speaker notes:" },
    { kind: "quote", text: "Remind them about the quiz." },
    { kind: "heading", level: 1, text: "Slide 2: Data" },
    { kind: "table", header: ["Plant", "Rate"], rows: [["Fern", "4.2"], ["A|B", "9"]] },
  ]);
});

test("numbered lists, tasks, code, rules and hidden markers", () => {
  const blocks = parseMarkdownBlocks(
    "1. First\n2. Second\n\n- [x] done\n- [ ] todo\n\n```\nlet a = 1;\n```\n\n---\n\n<!-- dace-excerpt:v2:abc -->\nText"
  );
  assert.deepEqual(blocks, [
    { kind: "list", ordered: true, items: [{ level: 0, text: "First" }, { level: 0, text: "Second" }] },
    {
      kind: "list",
      ordered: false,
      items: [
        { level: 0, text: "done", checked: true },
        { level: 0, text: "todo", checked: false },
      ],
    },
    { kind: "code", text: "let a = 1;" },
    { kind: "rule" },
    { kind: "paragraph", text: "Text" },
  ]);
});

test("inline styles become styled pieces and stray markers stay as text", () => {
  assert.deepEqual(parseInline("**Bold** and <u>under</u> and ==mark=="), [
    { text: "Bold", styles: ["bold"] },
    { text: " and ", styles: [] },
    { text: "under", styles: ["underline"] },
    { text: " and ", styles: [] },
    { text: "mark", styles: ["mark"] },
  ]);
  assert.deepEqual(parseInline("see [the site](https://x.org) now"), [
    { text: "see ", styles: [] },
    { text: "the site", styles: ["link"] },
    { text: " now", styles: [] },
  ]);
  assert.deepEqual(parseInline("snake_case_name and 2*3*4"), [{ text: "snake_case_name and 2*3*4", styles: [] }]);
  assert.deepEqual(parseInline("`a*b*c`"), [{ text: "a*b*c", styles: ["code"] }]);
  assert.deepEqual(parseInline(String.raw`price \*not italic\*`), [{ text: "price *not italic*", styles: [] }]);
  assert.deepEqual(parseInline("**unclosed"), [{ text: "**unclosed", styles: [] }]);
});

test("Speed Read skips underline tags and hidden markers", () => {
  assert.equal(normalizeSpeedText("<u>Information</u> is <!-- x --> key"), "Information is key");
});

test("the browser's own right-click menu is kept only for text", () => {
  assert.equal(allowsNativeContextMenu(null, "selected words"), true);
  assert.equal(allowsNativeContextMenu(null, ""), false);
  assert.equal(allowsNativeContextMenu(null, "   "), false);
});

test("the Reader and preview draw Markdown formatted, plain text as written", () => {
  const reader = readFileSync("src/reader/MarkdownReader.tsx", "utf8");
  assert.match(reader, /format === "plain" \?/);
  assert.match(reader, /<FormattedText content=\{content\} \/>/);
  const view = readFileSync("src/reader/ResearchReaderView.tsx", "utf8");
  assert.match(view, /format=\{viewerType === "text" \? "plain" : "markdown"\}/);
  const preview = readFileSync("src/attachments/DocumentPreviewModal.tsx", "utf8");
  assert.match(preview, /<FormattedText content=\{textContent \|\| ""\} \/>/);
  // Rendered as elements, never injected HTML.
  const formatted = readFileSync("src/reader/FormattedText.tsx", "utf8");
  assert.doesNotMatch(formatted, /dangerouslySetInnerHTML/);
  const shell = readFileSync("src/workspace/WorkspaceShell.tsx", "utf8");
  assert.match(shell, /useNativeContextMenuGuard\(\);/);
});
