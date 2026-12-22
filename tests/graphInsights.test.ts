import assert from "node:assert/strict";
import test from "node:test";
import { boundedDistance, computeInsights, describeKeystoneGroups, describeReach, findCutPoints } from "../src/graph/graphInsights.ts";
import { buildConfirmedAdjacency } from "../src/graph/graphModel.ts";
import { lexical, mention, node, semantic, typed } from "./graphFixtures.ts";

const options = { semanticThreshold: 0.5 };

test("suggestions are ranked by what they add, not by score alone", () => {
  // Island 1: a-b-c-d (chain). Island 2: x-y. Loose note: z.
  const nodes = ["a", "b", "c", "d", "x", "y", "z"].map((id) => node(id));
  const edges = [
    typed("ab", "a", "b"),
    typed("bc", "b", "c"),
    typed("cd", "c", "d"),
    typed("xy", "x", "y"),
    semantic("a", "c", 0.9), // two steps apart already
    semantic("a", "d", 0.7), // three steps apart
    semantic("d", "x", 0.66), // joins two islands
    semantic("b", "y", 0.4), // below threshold
    semantic("z", "a", 0.95), // a lone note: listed under orphans, not bridges
  ];
  const insights = computeInsights(nodes, edges, options);
  const reach = (id: string) => insights.suggestions.get(id)?.reach;
  assert.equal(reach("semantic-suggestion:a:c"), "near");
  assert.equal(reach("semantic-suggestion:a:d"), "far");
  assert.equal(reach("semantic-suggestion:d:x"), "joins-islands");
  assert.equal(insights.suggestions.has("semantic-suggestion:b:y"), false);
  // A 0.66 link between islands outranks a 0.9 link between near notes.
  assert.ok(insights.suggestions.get("semantic-suggestion:d:x")!.value > insights.suggestions.get("semantic-suggestion:a:c")!.value);
  assert.deepEqual(
    insights.bridges.map((item) => item.edge.id),
    ["semantic-suggestion:a:d", "semantic-suggestion:d:x"].sort((p, q) =>
      insights.suggestions.get(q)!.value - insights.suggestions.get(p)!.value
    )
  );
  assert.equal(insights.orphans[0].best?.edge.id, "semantic-suggestion:z:a");
  assert.equal(reach("semantic-suggestion:z:a"), "first-link");
  assert.match(describeReach(insights.suggestions.get("semantic-suggestion:z:a")!), /first link/);
  assert.match(describeReach(insights.suggestions.get("semantic-suggestion:d:x")!), /separate groups/);
  assert.match(describeReach(insights.suggestions.get("semantic-suggestion:a:c")!), /2 steps apart already/);
});

test("islands are named after their most linked note", () => {
  const nodes = [node("hub", { title: "Sleep" }), node("s1"), node("s2"), node("s3"), node("p", { title: "Pair A" }), node("q", { title: "Pair B" })];
  const edges = [typed("1", "s1", "hub"), typed("2", "s2", "hub"), typed("3", "s3", "hub"), typed("4", "p", "q")];
  const insights = computeInsights(nodes, edges, options);
  assert.equal(insights.islands.length, 2);
  assert.equal(insights.islandByNode.get("s2")!.title, "Sleep");
  // Ties go to the alphabetically first title, so names are stable.
  assert.equal(insights.islandByNode.get("q")!.title, "Pair A");
});

test("unlinked notes come with the best place they could go", () => {
  const nodes = [node("a"), node("b"), node("loose", { updated_at: "2026-05-01T00:00:00Z" }), node("lonely", { updated_at: "2026-06-01T00:00:00Z" })];
  const edges = [typed("ab", "a", "b"), semantic("loose", "a", 0.8), lexical("loose", "b", "same group", 0.65)];
  const insights = computeInsights(nodes, edges, options);
  assert.deepEqual(insights.orphans.map((item) => item.id), ["loose", "lonely"]);
  assert.equal(insights.orphans[0].best!.edge.id, "semantic-suggestion:loose:a");
  assert.equal(insights.orphans[1].best, null);
});

test("keystones are single notes that hold two real groups together", () => {
  // Two triangles joined only through k; plus a leaf on one triangle.
  const nodes = ["a1", "a2", "a3", "k", "b1", "b2", "b3", "leaf"].map((id) => node(id));
  const edges = [
    typed("1", "a1", "a2"), typed("2", "a2", "a3"), typed("3", "a3", "a1"),
    typed("4", "a1", "k"), typed("5", "k", "b1"),
    typed("6", "b1", "b2"), typed("7", "b2", "b3"), typed("8", "b3", "b1"),
    typed("9", "leaf", "b2"),
  ];
  const insights = computeInsights(nodes, edges, options);
  const ids = insights.keystones.map((item) => item.id).sort();
  // a1, k and b1 each split the island into two groups of two or more;
  // b2 only cuts off a single leaf, which is not a keystone.
  assert.deepEqual(ids, ["a1", "b1", "k"]);
  const k = insights.keystones.find((item) => item.id === "k")!;
  assert.deepEqual(k.parts, [4, 3]);
  assert.equal(describeKeystoneGroups([5, 3, 3, 1]), "groups of 5, 3 and 3 notes");
  assert.equal(describeKeystoneGroups([4, 2]), "groups of 4 and 2 notes");
});

test("cut points work without recursion on long chains", () => {
  const ids = Array.from({ length: 5000 }, (_, i) => `n${i}`);
  const edges = ids.slice(1).map((id, i) => typed(`e${i}`, ids[i], id));
  const adjacency = buildConfirmedAdjacency(edges);
  const cuts = findCutPoints(ids, adjacency);
  assert.equal(cuts.size, 4998);
  assert.deepEqual(cuts.get("n2500")!.sort((a, b) => a - b), [2499, 2500]);
});

test("islands that keep being suggested together are grouped", () => {
  const nodes = ["a", "b", "c", "x", "y", "z", "p", "q"].map((id) => node(id));
  const edges = [
    typed("1", "a", "b"), typed("2", "b", "c"),
    typed("3", "x", "y"), typed("4", "y", "z"),
    typed("5", "p", "q"),
    semantic("a", "x", 0.7), semantic("c", "z", 0.6),
    semantic("b", "p", 0.8),
  ];
  const insights = computeInsights(nodes, edges, options);
  assert.equal(insights.relatedIslands.length, 2);
  assert.equal(insights.relatedIslands[0].suggestions.length, 2);
  assert.deepEqual([insights.relatedIslands[0].a.key, insights.relatedIslands[0].b.key], ["a", "x"]);
});

test("mentions count as links, settings that are off hide suggestions", () => {
  const nodes = [node("a"), node("b"), node("c")];
  const edges = [mention("a", "b"), semantic("a", "c", 0.9), lexical("b", "c")];
  const off = computeInsights(nodes, edges, { semanticThreshold: 0.5, availability: { semantic: false, lexical: false } });
  assert.equal(off.suggestions.size, 0);
  assert.equal(off.islands.length, 1);
  assert.equal(boundedDistance(buildConfirmedAdjacency(edges), "a", "b", 3), 1);
});
