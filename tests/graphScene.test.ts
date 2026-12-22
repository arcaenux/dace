import assert from "node:assert/strict";
import test from "node:test";
import type { GraphEdge, GraphNode, KnowledgeGraphData } from "../src/knowledge/types.ts";
import { DEFAULT_GRAPH_FILTERS, type GraphFilters } from "../src/graph/graphModel.ts";
import { prepareLayoutInput } from "../src/graph/graphLayout.ts";
import { buildScene, type GraphMode, type SceneParams } from "../src/graph/graphScene.ts";
import { edgeStyle } from "../src/graph/graphTheme.ts";
import { lexical, mention, node, semantic, typed } from "./graphFixtures.ts";

function data(nodes: GraphNode[], edges: GraphEdge[]): KnowledgeGraphData {
  return { nodes, edges } as KnowledgeGraphData;
}

function scene(graph: KnowledgeGraphData, overrides: Partial<SceneParams> = {}, filters: Partial<GraphFilters> = {}) {
  return buildScene({
    data: graph,
    input: prepareLayoutInput(graph.nodes, graph.edges),
    filters: { ...DEFAULT_GRAPH_FILTERS, ...filters },
    availability: { lexical: true, semantic: true },
    mode: "atlas" as GraphMode,
    selectedNodeId: null,
    selectedEdgeId: null,
    focus: { rootId: null, depth: 1, hideOthers: false },
    path: { from: null, to: null, nodeIds: [], edgeIds: [] },
    searchMatchIds: new Set(),
    isolateIds: null,
    modeLayout: null,
    timelineCursor: null,
    ...overrides,
  });
}

const mixed = data(
  [node("a"), node("b"), node("c"), node("d"), node("e")],
  [
    typed("ab", "a", "b", "supports"),
    mention("b", "c"),
    typed("cd", "c", "d", "related_to", { origin: "accepted_semantic" }),
    semantic("a", "d", 0.82),
    semantic("a", "e", 0.41),
    lexical("d", "e"),
  ]
);

test("every link keeps its own category so saved and suggested links never look alike", () => {
  const result = scene(mixed);
  const byId = new Map(result.edges.map((edge) => [edge.id, edge.category]));
  assert.equal(byId.get("ab"), "explicit");
  assert.equal(byId.get("note:b:c"), "mention");
  assert.equal(byId.get("cd"), "accepted_semantic");
  assert.equal(byId.get("semantic-suggestion:a:d"), "semantic");
  assert.equal(byId.get("suggestion:d:e"), "suggestion");
  // 0.41 is below the default threshold, so it is counted but not drawn.
  assert.equal(byId.has("semantic-suggestion:a:e"), false);
  assert.equal(result.belowThreshold, 1);
  assert.equal(result.visibleConfirmed, 3);
  assert.equal(result.visibleSuggestions, 2);
});

test("saved links are solid, suggestions never are, and meaning strength shows in opacity", () => {
  const explicit = edgeStyle("explicit", "normal", null, true);
  const accepted = edgeStyle("accepted_semantic", "normal", null, true);
  const strong = edgeStyle("semantic", "normal", 0.9, false);
  const weak = edgeStyle("semantic", "normal", 0.45, false);
  const rule = edgeStyle("suggestion", "normal", 0.65, false);
  assert.deepEqual(explicit.dash, []);
  assert.equal(explicit.arrow, true);
  assert.deepEqual(accepted.dash, []);
  assert.equal(accepted.originMark, "semantic");
  assert.ok(strong.dash.length > 0 && rule.dash.length > 0);
  assert.notDeepEqual(strong.dash, rule.dash);
  assert.notEqual(strong.role, rule.role);
  assert.ok(strong.alpha > weak.alpha);
  assert.equal(strong.arrow, false);
  assert.equal(edgeStyle("explicit", "path", null, true).role, "brand");
  assert.ok(edgeStyle("explicit", "dim", null, true).alpha < explicit.alpha);
});

test("lowering the threshold reveals weaker meaning suggestions", () => {
  const result = scene(mixed, {}, { semanticThreshold: 0.4 });
  assert.ok(result.edges.some((edge) => edge.id === "semantic-suggestion:a:e"));
  assert.equal(result.belowThreshold, 0);
});

test("saved-only and suggestions-only views split the graph cleanly", () => {
  const saved = scene(mixed, {}, { relationshipView: "confirmed" });
  assert.equal(saved.visibleSuggestions, 0);
  assert.equal(saved.visibleConfirmed, 3);
  const suggested = scene(mixed, {}, { relationshipView: "suggested" });
  assert.equal(suggested.visibleConfirmed, 0);
  assert.equal(suggested.visibleSuggestions, 2);
});

test("selecting a note highlights its links and dims the rest", () => {
  const result = scene(mixed, { selectedNodeId: "a" });
  const a = result.nodeById.get("a")!;
  assert.equal(a.emphasis, "focus");
  assert.equal(a.ring, "selected");
  assert.equal(result.nodeById.get("b")!.emphasis, "near");
  assert.equal(result.nodeById.get("c")!.emphasis, "dim");
  const ab = result.edges.find((edge) => edge.id === "ab")!;
  assert.equal(ab.emphasis, "highlight");
  assert.ok(ab.label);
  assert.equal(result.edges.find((edge) => edge.id === "note:b:c")!.emphasis, "dim");
});

test("focus mode grades distance and keeps suggestion endpoints as context", () => {
  const graph = data(
    [node("r"), node("n1"), node("n2"), node("far"), node("hint")],
    [typed("e1", "r", "n1"), typed("e2", "n1", "n2"), typed("e3", "n2", "far"), semantic("r", "hint", 0.9)]
  );
  const result = scene(graph, { mode: "focus", focus: { rootId: "r", depth: 2, hideOthers: false } });
  assert.equal(result.nodeById.get("r")!.emphasis, "focus");
  assert.equal(result.nodeById.get("n1")!.emphasis, "near");
  assert.equal(result.nodeById.get("n2")!.emphasis, "normal");
  assert.equal(result.nodeById.get("far")!.emphasis, "dim");
  assert.equal(result.nodeById.get("hint")!.emphasis, "context");

  const hidden = scene(graph, { mode: "focus", focus: { rootId: "r", depth: 1, hideOthers: true } });
  assert.deepEqual([...hidden.nodeById.keys()].sort(), ["hint", "n1", "r"]);
});

test("a path is drawn even through links the filters hide", () => {
  const graph = data([node("a"), node("b"), node("c")], [typed("ab", "a", "b"), mention("b", "c")]);
  const filters = { categories: { ...DEFAULT_GRAPH_FILTERS.categories, mention: false } };
  const result = scene(
    graph,
    { mode: "path", path: { from: "a", to: "c", nodeIds: ["a", "b", "c"], edgeIds: ["ab", "note:b:c"] } },
    filters
  );
  assert.deepEqual(result.edges.map((edge) => edge.emphasis).sort(), ["path", "path"]);
  assert.equal(result.nodeById.get("a")!.ring, "endpoint");
  assert.equal(result.nodeById.get("c")!.ring, "endpoint");
  assert.equal(result.nodeById.get("b")!.emphasis, "near");
});

test("search marks matches without hiding anything", () => {
  const result = scene(mixed, { searchMatchIds: new Set(["c"]) });
  assert.equal(result.nodes.length, 5);
  assert.equal(result.nodeById.get("c")!.ring, "search");
  assert.ok(result.nodeById.get("c")!.labelPriority >= 800);
});

test("isolating an island keeps only its notes", () => {
  const result = scene(mixed, { isolateIds: new Set(["a", "b"]) });
  assert.deepEqual([...result.nodeById.keys()].sort(), ["a", "b"]);
  assert.deepEqual(result.edges.map((edge) => edge.id), ["ab"]);
});

test("timeline shows saved links only, as of the cursor", () => {
  const graph = data(
    [node("a", { created_at: "2026-01-01T00:00:00Z" }), node("b", { created_at: "2026-01-01T00:00:00Z" }), node("late", { created_at: "2026-06-01T00:00:00Z" })],
    [typed("ab", "a", "b", "related_to", { created_at: "2026-03-01T00:00:00Z" }), semantic("a", "late", 0.9)]
  );
  const early = scene(graph, { mode: "timeline", timelineCursor: Date.parse("2026-02-01T00:00:00Z") });
  assert.deepEqual([...early.nodeById.keys()].sort(), ["a", "b"]);
  assert.equal(early.edges.length, 0);
  const all = scene(graph, { mode: "timeline", timelineCursor: null });
  assert.deepEqual(all.edges.map((edge) => edge.id), ["ab"]);
  assert.equal(all.edgeShape, "arc");
});

test("parallel links between the same notes are offset so both stay visible", () => {
  const graph = data([node("a"), node("b")], [typed("x", "a", "b", "supports"), typed("y", "b", "a", "contradicts")]);
  const result = scene(graph);
  // The renderer bends perpendicular to each link's own direction, so compare
  // the offsets in one shared (sorted-pair) frame.
  const sides = result.edges.map((edge) => edge.curve * (edge.sourceId < edge.targetId ? 1 : -1));
  assert.equal(sides.length, 2);
  assert.ok(sides.every((side) => side !== 0));
  assert.notEqual(Math.sign(sides[0]), Math.sign(sides[1]));
});

test("a suggestion setting that is off hides its links entirely", () => {
  const result = buildScene({
    ...{
      data: mixed,
      input: prepareLayoutInput(mixed.nodes, mixed.edges),
      filters: DEFAULT_GRAPH_FILTERS,
      mode: "atlas" as GraphMode,
      selectedNodeId: null,
      selectedEdgeId: null,
      focus: { rootId: null, depth: 1, hideOthers: false },
      path: { from: null, to: null, nodeIds: [], edgeIds: [] },
      searchMatchIds: new Set<string>(),
      isolateIds: null,
      modeLayout: null,
      timelineCursor: null,
    },
    availability: { lexical: false, semantic: false },
  });
  assert.equal(result.visibleSuggestions, 0);
});
