import assert from "node:assert/strict";
import test from "node:test";
import type { SearchResult } from "../src/documents/documentTextApi.ts";
import { splitIndexText } from "../src/documents/documentTextModel.ts";
import { groupSearchResults, splitMarkedExcerpt } from "../src/documents/searchModel.ts";

const result = (category: SearchResult["category"], id: string): SearchResult => ({
  id,
  category,
  title: id,
  subtitle: "",
  excerpt: "",
  attachment_id: null,
  page_number: null,
});

test("universal search groups results in the promised order and omits empty groups", () => {
  const groups = groupSearchResults([
    result("inside-documents", "page"),
    result("notes", "note"),
    result("documents", "document"),
    result("highlights", "highlight"),
  ]);
  assert.deepEqual(groups.map((group) => group.label), [
    "Documents", "Notes", "Highlights", "Inside documents",
  ]);
  assert.deepEqual(groups[3].items.map((item) => item.id), ["page"]);
});

test("excerpt markers become safe text and highlighted text segments", () => {
  assert.deepEqual(splitMarkedExcerpt("A \u0001matched\u0002 phrase"), [
    { text: "A ", marked: false },
    { text: "matched", marked: true },
    { text: " phrase", marked: false },
  ]);
});

test("long text documents are split into ordered, bounded index batches", () => {
  const text = "a".repeat(165_000);
  const pages = splitIndexText(text);
  assert.deepEqual(pages.map((page) => page.page), [1, 2, 3]);
  assert.deepEqual(pages.map((page) => page.text.length), [80_000, 80_000, 5_000]);
  assert.equal(pages.map((page) => page.text).join(""), text);
  assert.deepEqual(splitIndexText(""), [{ page: 1, text: "" }]);
});
