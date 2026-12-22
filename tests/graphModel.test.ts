import test from "node:test";
import assert from "node:assert/strict";
import { lexical, mention, node, semantic, typed } from "./graphFixtures.ts";
import {
  DEFAULT_GRAPH_FILTERS,
  buildHierarchyForest,
  classifyEdge,
  computeDegrees,
  computeTimelineBounds,
  detectConnectedComponents,
  filterGraphEdges,
  filterGraphNodes,
  findExplicitPaths,
  findSuggestionsBetween,
  focusNeighborhood,
  searchGraphNodes,
  shortestExplicitPath,
  type GraphFilters,
} from "../src/graph/graphModel.ts";

const filters = (patch: Partial<GraphFilters> = {}): GraphFilters => ({
  ...DEFAULT_GRAPH_FILTERS,
  ...patch,
  categories: { ...DEFAULT_GRAPH_FILTERS.categories, ...(patch.categories ?? {}) },
  nodeKinds: { ...DEFAULT_GRAPH_FILTERS.nodeKinds, ...(patch.nodeKinds ?? {}) },
});

test("edges are classified from the backend's origin and kind, never guessed", () => {
  assert.equal(classifyEdge(typed("a", "1", "2")), "explicit");
  assert.equal(classifyEdge(typed("b", "1", "2", "related_to", { origin: "auto_link" })), "explicit");
  assert.equal(classifyEdge(typed("c", "1", "2", "related_to", { origin: "accepted_semantic", score: 0.8 })), "accepted_semantic");
  assert.equal(classifyEdge(typed("d", "1", "2", "builds_on", { origin: "accepted_lexical" })), "accepted_lexical");
  assert.equal(classifyEdge(mention("1", "2")), "mention");
  assert.equal(classifyEdge(semantic("1", "2", 0.7)), "semantic");
  assert.equal(classifyEdge(lexical("1", "2")), "suggestion");
  // A lexical suggestion that merely mentions "similar meaning" in its reason
  // is still a rule-based suggestion: origin decides.
  assert.equal(classifyEdge(lexical("1", "2", "mentions similar meaning")), "suggestion");
});

test("connected components use confirmed relationships only", () => {
  const nodes = ["a", "b", "c", "d", "e", "f"].map((id) => node(id));
  const edges = [typed("1", "a", "b"), mention("b", "c"), semantic("c", "d", 0.99), lexical("d", "e"), typed("2", "e", "f", "part_of", { origin: "accepted_semantic" })];
  const { components, componentByNode } = detectConnectedComponents(nodes, edges);
  assert.deepEqual(components, [["a", "b", "c"], ["e", "f"], ["d"]]);
  assert.notEqual(componentByNode.get("c"), componentByNode.get("d"), "a meaning suggestion must not merge islands");
  assert.notEqual(componentByNode.get("d"), componentByNode.get("e"), "a rule-based suggestion must not merge islands");
});

test("degrees count each confirmed neighbour once and ignore suggestions", () => {
  const nodes = ["a", "b", "c"].map((id) => node(id));
  const degrees = computeDegrees(nodes, [typed("1", "a", "b"), mention("a", "b"), semantic("a", "c", 0.9)]);
  assert.equal(degrees.get("a"), 1);
  assert.equal(degrees.get("c"), 0);
});

test("relationship filters: view, categories, relation type and threshold", () => {
  const edges = [
    typed("t1", "a", "b", "builds_on"),
    typed("t2", "b", "c", "part_of"),
    mention("a", "c"),
    semantic("a", "d", 0.82),
    semantic("b", "d", 0.41),
    lexical("c", "d"),
  ];
  const ids = (f: GraphFilters, availability?: { lexical: boolean; semantic: boolean }) =>
    filterGraphEdges(edges, f, availability).edges.map((edge) => edge.id).sort();

  assert.equal(ids(filters()).length, 5, "0.41 is below the default threshold");
  assert.equal(filterGraphEdges(edges, filters()).belowThreshold, 1);
  assert.deepEqual(ids(filters({ semanticThreshold: 0.3 })).length, 6);
  assert.deepEqual(ids(filters({ relationshipView: "confirmed" })), ["note:a:c", "t1", "t2"]);
  assert.deepEqual(ids(filters({ relationshipView: "suggested" })), ["semantic-suggestion:a:d", "suggestion:c:d"]);
  assert.deepEqual(
    ids(filters({ relationType: "builds_on" })),
    ["semantic-suggestion:a:d", "suggestion:c:d", "t1"],
    "relation type narrows confirmed links; suggestions have no type yet"
  );
  assert.deepEqual(ids(filters({ categories: { ...DEFAULT_GRAPH_FILTERS.categories, semantic: false } })), ["note:a:c", "suggestion:c:d", "t1", "t2"]);
  assert.deepEqual(ids(filters(), { lexical: false, semantic: false }), ["note:a:c", "t1", "t2"], "settings that turn suggestions off win");
  assert.equal(filterGraphEdges(edges, filters({ showEdges: false })).edges.length, 0);
});

test("edges to hidden notes are dropped and node kinds filter notes", () => {
  const nodes = [node("a"), node("b", { kind: "source_note" }), node("c", { kind: "inbox" })];
  const visible = filterGraphNodes(nodes, filters({ nodeKinds: { ...DEFAULT_GRAPH_FILTERS.nodeKinds, inbox: false } }));
  assert.deepEqual(visible.map((n) => n.id), ["a", "b"]);
  const result = filterGraphEdges([typed("1", "a", "b"), typed("2", "b", "c")], filters(), undefined, new Set(visible.map((n) => n.id)));
  assert.deepEqual(result.edges.map((edge) => edge.id), ["1"]);
});

test("paths use confirmed relationships only and never similarity", () => {
  const nodes = ["a", "b", "c", "d", "x"].map((id) => node(id));
  const edges = [typed("1", "a", "b"), mention("b", "c"), typed("2", "c", "d"), semantic("a", "x", 0.97), semantic("x", "d", 0.97)];
  const path = shortestExplicitPath(nodes, edges, "a", "d");
  assert.deepEqual(path?.nodeIds, ["a", "b", "c", "d"]);
  assert.equal(shortestExplicitPath(nodes, edges, "a", "x"), null, "no confirmed path even though a suggestion exists");
  assert.equal(findSuggestionsBetween(edges, "x", "a").length, 1, "the suggestion is reported separately");
});

test("alternative paths are distinct and shortest first", () => {
  const nodes = ["a", "b", "c", "d", "e"].map((id) => node(id));
  const edges = [typed("1", "a", "b"), typed("2", "b", "e"), typed("3", "a", "c"), typed("4", "c", "e"), typed("5", "a", "d"), typed("6", "d", "c")];
  const paths = findExplicitPaths(nodes, edges, "a", "e", 3);
  assert.equal(paths.length, 3);
  assert.deepEqual(paths.map((p) => p.edges.length), [2, 2, 3]);
  assert.equal(new Set(paths.map((p) => p.nodeIds.join(">"))).size, 3);
  assert.deepEqual(findExplicitPaths(nodes, [typed("1", "a", "b")], "a", "b")[0].nodeIds, ["a", "b"]);
});

test("focus neighbourhood expands one confirmed level at a time", () => {
  const nodes = ["a", "b", "c", "d", "z"].map((id) => node(id));
  const edges = [typed("1", "a", "b"), typed("2", "b", "c"), mention("c", "d"), semantic("a", "z", 0.9)];
  const one = focusNeighborhood(nodes, edges, "a", 1);
  assert.deepEqual([...one.nodeIds].sort(), ["a", "b"]);
  assert.equal(one.canExpand, true);
  const two = focusNeighborhood(nodes, edges, "a", 2);
  assert.deepEqual([...two.nodeIds].sort(), ["a", "b", "c"]);
  assert.equal(two.distances.get("c"), 2);
  const all = focusNeighborhood(nodes, edges, "a", 3);
  assert.equal(all.canExpand, false);
  assert.equal(all.nodeIds.has("z"), false, "suggestions are not neighbours");
  assert.equal(focusNeighborhood(nodes, edges, "missing", 2).rootId, null);
});

test("structure uses only directional structural relations", () => {
  const nodes = ["root", "part", "example", "loose", "other"].map((id) => node(id, { title: id }));
  const edges = [
    typed("1", "part", "root", "part_of"),
    typed("2", "example", "part", "example_of"),
    typed("3", "loose", "root", "related_to"),
    typed("4", "other", "root", "explains"),
    semantic("loose", "part", 0.9),
    typed("5", "part", "example", "part_of"),
  ];
  const forest = buildHierarchyForest(nodes, edges);
  assert.equal(forest.parentByNode.get("part"), "root");
  assert.equal(forest.parentByNode.get("example"), "part");
  assert.deepEqual(forest.roots, ["root"]);
  assert.deepEqual(forest.orphans, ["loose", "other"]);
  assert.deepEqual(forest.extraEdges.map((edge) => edge.id), ["5"], "the cycle-forming link is kept aside, not dropped");
});

test("timeline bounds use real timestamps and ignore suggestions", () => {
  const nodes = [node("a", { created_at: "2026-02-01T00:00:00Z" }), node("b", { created_at: "", updated_at: "" })];
  const bounds = computeTimelineBounds(nodes, [semantic("a", "b", 0.9)]);
  assert.equal(bounds.hasTimestamps, true);
  assert.equal(bounds.min, Date.parse("2026-02-01T00:00:00Z"));
  assert.equal(bounds.nodeTimes.get("b"), null, "an undated note stays undated");
  assert.equal(bounds.edgeTimes.size, 0);
});

test("search ranks titles first and matches indexed content", () => {
  const nodes = [
    node("1", { title: "Attention mechanisms", search_text: "transformers use attention" }),
    node("2", { title: "Sleep", search_text: "memory consolidation and attention span" }),
    node("3", { title: "Gardening", tags: ["attention-economy"] }),
  ];
  const results = searchGraphNodes(nodes, "attention");
  assert.deepEqual(results.map((r) => r.node.id), ["1", "3", "2"]);
  assert.equal(results[0].matchedIn, "title");
  assert.equal(results[2].matchedIn, "content");
  assert.match(results[2].snippet, /attention span/);
  assert.deepEqual(searchGraphNodes(nodes, "memory sleep").map((r) => r.node.id), ["2"]);
  assert.deepEqual(searchGraphNodes(nodes, "   "), []);
});

test("empty graphs are handled everywhere", () => {
  assert.deepEqual(detectConnectedComponents([], []).components, []);
  assert.equal(shortestExplicitPath([], [], "a", "b"), null);
  assert.equal(computeTimelineBounds([], []).hasTimestamps, false);
  assert.deepEqual(buildHierarchyForest([], []).roots, []);
  assert.deepEqual(filterGraphEdges([], DEFAULT_GRAPH_FILTERS).edges, []);
});
