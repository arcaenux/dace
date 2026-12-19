import assert from "node:assert/strict";
import test from "node:test";
import { findKnownIdeaMatches } from "../src/reader/knownIdeas.ts";
import type { KnowledgeRecordSummary } from "../src/knowledge/types.ts";

const note = (id: string, title: string, aliases: string[] = []): KnowledgeRecordSummary => ({
  id, title, aliases, preview: `${title} preview`, created_at: "now", updated_at: "now",
  tags: [], kind: "note", source_id: null,
});

test("Reader matches note titles and aliases without case or accent sensitivity", () => {
  const records = [note("deadlock", "Deadlock"), note("queue", "Queue theory", ["Café Queue"])];
  const matches = findKnownIdeaMatches("A DEADLOCK and cafe queue appear here.", records);
  assert.deepEqual(matches.map((match) => [match.record.id, match.start, match.end]), [
    ["deadlock", 2, 10], ["queue", 15, 25],
  ]);
});

test("Reader matching uses whole words and skips titles shorter than four characters", () => {
  const records = [note("cat", "Cat"), note("lock", "Lock"), note("deadlock", "Deadlock")];
  const text = "Concatenate locks; deadlocks differ from Deadlock.";
  const matches = findKnownIdeaMatches(text, records);
  assert.deepEqual(matches.map((match) => match.record.id), ["deadlock"]);
  assert.equal(matches[0].start, text.lastIndexOf("Deadlock"));
});

test("overlapping titles prefer the longest matching note", () => {
  const records = [note("short", "Memory"), note("long", "Working memory")];
  const matches = findKnownIdeaMatches("Working memory helps.", records);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].record.id, "long");
});
