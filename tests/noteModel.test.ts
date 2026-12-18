import assert from "node:assert/strict";
import test from "node:test";
import { appendInboxContent } from "../src/knowledge/inboxCapture.ts";
import { filterWikiSuggestions, parseWikiLinkAt, parseWikiQuery, replaceWikiTitle } from "../src/knowledge/wikiLinks.ts";
import { isQuickCaptureShortcut } from "../src/core/keyRules.ts";

test("wiki query narrows note titles and preserves the readable Markdown form", () => {
  const query = parseWikiQuery("The cause is [[Dea", 18);
  assert.deepEqual(query, { query: "Dea", from: 13, to: 18 });
  const titles = filterWikiSuggestions(
    [{ title: "Deadlock" }, { title: "Data flow" }, { title: "Reading" }],
    query?.query || ""
  );
  assert.deepEqual(titles.map((note) => note.title), ["Deadlock"]);
  assert.deepEqual(parseWikiLinkAt("A [[Deadlock]] happens", 8), {
    title: "Deadlock",
    from: 2,
    to: 14,
  });
  assert.equal(replaceWikiTitle("See [[deadlock]] and [[Deadlock theory]]", "Deadlock", "Deadlock II"),
    "See [[Deadlock II]] and [[Deadlock theory]]");
});

test("Inbox appends one trimmed line and the global shortcut works with Ctrl or Command", () => {
  assert.equal(appendInboxContent("First line\n ", "  Second line  "), "First line\nSecond line");
  assert.equal(appendInboxContent("", "  First thought  "), "First thought");
  assert.equal(appendInboxContent("Existing", "  "), "Existing");
  assert.equal(isQuickCaptureShortcut({ key: "n", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false }), true);
  assert.equal(isQuickCaptureShortcut({ key: "N", ctrlKey: false, metaKey: true, shiftKey: true, altKey: false }), true);
  assert.equal(isQuickCaptureShortcut({ key: "n", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }), false);
});
