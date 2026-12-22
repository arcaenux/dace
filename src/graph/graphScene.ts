import type { GraphEdge, KnowledgeGraphData } from "../knowledge/types.ts";
import { getRelationMeta } from "../knowledge/relationshipConstants.ts";
import {
  SYMMETRIC_RELATIONS,
  classifyEdge,
  edgePairKey,
  edgeScore,
  filterGraphEdges,
  filterGraphNodes,
  focusNeighborhood,
  isConfirmedCategory,
  isSuggestionCategory,
  nodeTimestamp,
  parseTimestamp,
  type EdgeCategory,
  type GraphFilters,
  type NodeKindKey,
  type SuggestionAvailability,
} from "./graphModel.ts";
import { truncateLabel, type LabelSide, type LayoutInput, type ModeLayout } from "./graphLayout.ts";
import { CATEGORY_INFO, type EdgeEmphasis, type NodeEmphasis } from "./graphTheme.ts";

/**
 * Turns graph data plus the current view state into what should be drawn:
 * which notes and links are visible, which are emphasised, dimmed or
 * labelled. Pure, so every mode's rules are unit-tested.
 */

export type GraphMode = "atlas" | "focus" | "path" | "structure" | "timeline";

export interface RenderNode {
  id: string;
  kind: NodeKindKey;
  radius: number;
  degree: number;
  title: string;
  label: string;
  emphasis: NodeEmphasis;
  ring: "selected" | "endpoint" | "search" | null;
  /** Higher wins when labels compete for space; 0 means only on hover. */
  labelPriority: number;
  labelSide: LabelSide;
}

export interface RenderEdge {
  id: string;
  sourceId: string;
  targetId: string;
  category: EdgeCategory;
  directed: boolean;
  score: number | null;
  emphasis: EdgeEmphasis;
  /** Perpendicular offset (world units) so parallel links stay separate. */
  curve: number;
  label: string | null;
}

export interface SceneConnector {
  points: number[];
  emphasis: "highlight" | "normal" | "dim";
}

export interface Scene {
  nodes: RenderNode[];
  edges: RenderEdge[];
  nodeById: Map<string, RenderNode>;
  connectors: SceneConnector[];
  edgeShape: "straight" | "arc";
  showIslands: boolean;
  /** Pending meaning suggestions hidden by the similarity threshold. */
  belowThreshold: number;
  visibleSuggestions: number;
  visibleConfirmed: number;
}

export interface SceneParams {
  data: KnowledgeGraphData;
  input: LayoutInput;
  filters: GraphFilters;
  availability: SuggestionAvailability;
  mode: GraphMode;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  focus: { rootId: string | null; depth: number; hideOthers: boolean };
  path: { from: string | null; to: string | null; nodeIds: string[]; edgeIds: string[] };
  searchMatchIds: Set<string>;
  isolateIds: Set<string> | null;
  modeLayout: ModeLayout | null;
  /** Timeline: show only what existed at this time. */
  timelineCursor: number | null;
}

const EMPHASIS_RANK: Record<NodeEmphasis, number> = { faint: 0, dim: 1, context: 2, normal: 3, near: 4, focus: 5 };

function edgeLabel(edge: GraphEdge, category: EdgeCategory): string {
  if (category === "mention") return "mentions";
  if (category === "semantic") {
    const score = edgeScore(edge);
    return score === null ? "similar meaning" : `similar meaning ${score.toFixed(2)}`;
  }
  if (category === "suggestion") return edge.description || "suggested";
  return getRelationMeta(edge.relation_type).label.toLowerCase();
}

export function buildScene(params: SceneParams): Scene {
  const { data, input, filters, availability, mode } = params;
  const byId = new Map(data.nodes.map((node) => [node.id, node]));

  // 1. Which notes exist in this view.
  let visibleIds = new Set(filterGraphNodes(data.nodes, filters).map((node) => node.id));
  if (params.modeLayout && (mode === "structure" || mode === "timeline")) {
    visibleIds = new Set([...visibleIds].filter((id) => params.modeLayout!.included.has(id)));
  }
  if (params.isolateIds && (mode === "atlas" || mode === "focus" || mode === "path")) {
    visibleIds = new Set([...visibleIds].filter((id) => params.isolateIds!.has(id)));
  }
  if (mode === "timeline" && params.timelineCursor !== null) {
    visibleIds = new Set(
      [...visibleIds].filter((id) => {
        const node = byId.get(id);
        const time = node ? nodeTimestamp(node) : null;
        return time === null || time <= (params.timelineCursor as number);
      })
    );
  }

  // 2. Which links, before mode rules.
  const filtered = filterGraphEdges(data.edges, filters, availability, visibleIds);
  let edges = filtered.edges;
  const pathEdgeIds = new Set(params.path.edgeIds);
  const pathNodeIds = new Set(params.path.nodeIds);

  if (mode === "path" && pathEdgeIds.size > 0) {
    // The route is always shown, even through links the filters hide.
    const present = new Set(edges.map((edge) => edge.id));
    for (const edge of data.edges) {
      if (pathEdgeIds.has(edge.id) && !present.has(edge.id)) edges.push(edge);
    }
    for (const id of pathNodeIds) visibleIds.add(id);
  }
  if (mode === "timeline") {
    // History shows saved links only, at the time they were made.
    edges = edges.filter((edge) => {
      if (!isConfirmedCategory(classifyEdge(edge))) return false;
      if (params.timelineCursor === null) return true;
      const time = parseTimestamp(edge.created_at);
      return time === null || time <= params.timelineCursor;
    });
  }
  if (mode === "structure") {
    const extra = params.modeLayout?.extraEdgeIds ?? new Set<string>();
    edges = edges.filter((edge) => extra.has(edge.id));
  }

  // 3. Emphasis per mode.
  const emphasis = new Map<string, NodeEmphasis>();
  const ring = new Map<string, RenderNode["ring"]>();
  const priority = new Map<string, number>();
  const edgeEmphasis = new Map<string, EdgeEmphasis>();
  const setNode = (id: string, value: NodeEmphasis, labelPriority: number) => {
    const current = emphasis.get(id);
    if (!current || EMPHASIS_RANK[value] > EMPHASIS_RANK[current]) emphasis.set(id, value);
    priority.set(id, Math.max(priority.get(id) ?? 0, labelPriority));
  };

  const selectedEdge = params.selectedEdgeId ? edges.find((edge) => edge.id === params.selectedEdgeId) ?? null : null;

  if (mode === "focus" && params.focus.rootId && visibleIds.has(params.focus.rootId)) {
    const hood = focusNeighborhood(
      data.nodes.filter((node) => visibleIds.has(node.id)),
      edges,
      params.focus.rootId,
      params.focus.depth
    );
    const root = params.focus.rootId;
    // Suggestions from the focused note are context worth seeing.
    const contextIds = new Set<string>();
    for (const edge of edges) {
      if (!isSuggestionCategory(classifyEdge(edge))) continue;
      if (edge.source === root) contextIds.add(edge.target);
      if (edge.target === root) contextIds.add(edge.source);
    }
    for (const id of visibleIds) {
      const distance = hood.distances.get(id);
      if (id === root) setNode(id, "focus", 1000);
      else if (distance === 1) setNode(id, "near", 600);
      else if (distance !== undefined) setNode(id, "normal", 400 - distance * 40);
      else if (contextIds.has(id)) setNode(id, "context", 300);
      else setNode(id, params.focus.hideOthers ? "faint" : "dim", 0);
    }
    if (params.focus.hideOthers) {
      visibleIds = new Set([...visibleIds].filter((id) => hood.nodeIds.has(id) || contextIds.has(id)));
    }
    ring.set(root, "selected");
    for (const edge of edges) {
      const inside = hood.edgeIds.has(edge.id);
      const touchesRoot = edge.source === root || edge.target === root;
      edgeEmphasis.set(edge.id, touchesRoot ? "highlight" : inside ? "normal" : "dim");
    }
  } else if (mode === "path" && (params.path.from || params.path.to)) {
    for (const id of visibleIds) setNode(id, pathNodeIds.has(id) ? "near" : "dim", pathNodeIds.has(id) ? 700 : 0);
    for (const id of [params.path.from, params.path.to]) {
      if (id && visibleIds.has(id)) {
        setNode(id, "focus", 1000);
        ring.set(id, "endpoint");
      }
    }
    for (const edge of edges) edgeEmphasis.set(edge.id, pathEdgeIds.has(edge.id) ? "path" : "dim");
  } else if (params.selectedNodeId && visibleIds.has(params.selectedNodeId)) {
    const selected = params.selectedNodeId;
    const neighbours = new Set<string>();
    for (const edge of edges) {
      if (edge.source === selected) neighbours.add(edge.target);
      if (edge.target === selected) neighbours.add(edge.source);
    }
    for (const id of visibleIds) {
      if (id === selected) setNode(id, "focus", 1000);
      else if (neighbours.has(id)) setNode(id, "near", 600);
      else setNode(id, "dim", 0);
    }
    ring.set(selected, "selected");
    for (const edge of edges) {
      edgeEmphasis.set(edge.id, edge.source === selected || edge.target === selected ? "highlight" : "dim");
    }
  } else if (selectedEdge) {
    for (const id of visibleIds) {
      const end = id === selectedEdge.source || id === selectedEdge.target;
      setNode(id, end ? "focus" : "dim", end ? 900 : 0);
    }
    for (const edge of edges) edgeEmphasis.set(edge.id, edge.id === selectedEdge.id ? "highlight" : "dim");
  }

  // Search rings never hide context; they only mark matches.
  for (const id of params.searchMatchIds) {
    if (!visibleIds.has(id)) continue;
    if (!ring.has(id)) ring.set(id, "search");
    priority.set(id, Math.max(priority.get(id) ?? 0, 800));
  }

  // 4. Assemble render lists.
  const nodes: RenderNode[] = [];
  for (const id of visibleIds) {
    const node = byId.get(id);
    const geometry = input.geometry.get(id);
    if (!node || !geometry) continue;
    const nodeEmphasis = emphasis.get(id) ?? "normal";
    const basePriority = nodeEmphasis === "dim" || nodeEmphasis === "faint" ? 0 : 100 + Math.min(200, geometry.degree * 12);
    nodes.push({
      id,
      kind: geometry.kind,
      radius: geometry.radius,
      degree: geometry.degree,
      title: node.title || "Untitled note",
      label: truncateLabel(node.title),
      emphasis: nodeEmphasis,
      ring: ring.get(id) ?? null,
      labelPriority: Math.max(basePriority, priority.get(id) ?? 0),
      labelSide: params.modeLayout?.labelSide.get(id) ?? "below",
    });
  }
  nodes.sort((a, b) => EMPHASIS_RANK[a.emphasis] - EMPHASIS_RANK[b.emphasis] || (a.id < b.id ? -1 : 1));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  const renderEdges: RenderEdge[] = [];
  const pairCounts = new Map<string, number>();
  const kept = edges.filter((edge) => nodeById.has(edge.source) && nodeById.has(edge.target) && edge.source !== edge.target);
  for (const edge of kept) {
    const key = edgePairKey(edge.source, edge.target);
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();
  let visibleSuggestions = 0;
  let visibleConfirmed = 0;
  for (const edge of kept) {
    const category = classifyEdge(edge);
    if (isConfirmedCategory(category)) visibleConfirmed += 1;
    else visibleSuggestions += 1;
    const key = edgePairKey(edge.source, edge.target);
    const count = pairCounts.get(key) ?? 1;
    const index = pairSeen.get(key) ?? 0;
    pairSeen.set(key, index + 1);
    // Offsets are relative to the canonical (sorted) direction of the pair.
    const sign = edge.source < edge.target ? 1 : -1;
    const curve = count > 1 ? (index - (count - 1) / 2) * 22 * sign : 0;
    const emphasisValue = edgeEmphasis.get(edge.id) ?? "normal";
    renderEdges.push({
      id: edge.id,
      sourceId: edge.source,
      targetId: edge.target,
      category,
      directed: CATEGORY_INFO[category].confirmed && !SYMMETRIC_RELATIONS.has(edge.relation_type),
      score: edgeScore(edge),
      emphasis: emphasisValue,
      curve,
      label: emphasisValue === "highlight" || emphasisValue === "path" ? edgeLabel(edge, category) : null,
    });
  }
  const order: Record<EdgeEmphasis, number> = { dim: 0, normal: 1, highlight: 2, path: 3 };
  renderEdges.sort((a, b) => order[a.emphasis] - order[b.emphasis]);

  const connectors: SceneConnector[] = [];
  if (mode === "structure" && params.modeLayout) {
    const selected = params.selectedNodeId;
    const edgeById = new Map(data.edges.map((edge) => [edge.id, edge]));
    for (const connector of params.modeLayout.connectors) {
      const edge = edgeById.get(connector.edgeId);
      if (edge && (!nodeById.has(edge.source) || !nodeById.has(edge.target))) continue;
      const touches = Boolean(selected && edge && (edge.source === selected || edge.target === selected));
      connectors.push({ points: connector.points, emphasis: touches ? "highlight" : selected ? "dim" : "normal" });
    }
  }

  return {
    nodes,
    edges: renderEdges,
    nodeById,
    connectors,
    edgeShape: mode === "timeline" ? "arc" : "straight",
    showIslands: mode === "atlas" || mode === "focus" || mode === "path",
    belowThreshold: filtered.belowThreshold,
    visibleSuggestions,
    visibleConfirmed,
  };
}
