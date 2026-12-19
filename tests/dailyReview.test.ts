import test from "node:test";
import assert from "node:assert/strict";
import { extractFlashcards } from "../src/extras/dailyReview/flashcards.ts";

test("flashcards parse question equals answer without altering source", () => {
  const source = "# Study\nWhat is a cell? == The basic unit of life.\nempty ==   \n two == two";
  const cards = extractFlashcards(source);
  assert.deepEqual(cards.map(({ question, answer }) => [question, answer]), [
    ["What is a cell?", "The basic unit of life."],
    ["two", "two"],
  ]);
  assert.equal(cards[0].hash.length, 8);
  assert.equal(source.includes("What is a cell? == The basic unit of life."), true);
});
