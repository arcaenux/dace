import { stripMarkdownPreview } from "../knowledge/markdownFormat";
import { useEffect, useMemo, useState, type FC, type ReactNode } from "react";
import { ArrowLeftRight, ArrowRight, Check, ExternalLink, Focus, Network, Route, Wand2, X } from "lucide-react";
import type { GraphEdge, GraphNode } from "../knowledge/types.ts";
import { RELATION_TYPES, getRelationMeta } from "../knowledge/relationshipConstants.ts";
import {
  classifyEdge,
  edgeScore,
  findSuggestionsBetween,
  isConfirmedCategory,
  nodeKind,
  type EdgeCategory,
  type ExplicitPath,
  type SuggestionAvailability,
} from "./graphModel.ts";
import { CATEGORY_INFO, KIND_INFO } from "./graphTheme.ts";
import { explainSemanticLink, type SemanticLinkExplanation } from "./graphApi.ts";
import { describeKeystoneGroups, describeReach, type Keystone, type SuggestionInsight } from "./graphInsights.ts";

/**
 * The contextual inspector: everything that belongs next to the canvas
 * rather than on it. Suggestions can be accepted or dismissed here, and every
 * explanation shown comes from stored data (scores, reasons, indexed
 * passages); nothing is generated.
 */

const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

function formatDate(value: string | undefined | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? dateFormat.format(time) : null;
}

const KindGlyph: FC<{ kind: ReturnType<typeof nodeKind> }> = ({ kind }) => (
  <span className={`cx-kind-glyph is-${KIND_INFO[kind].shape}`} aria-hidden="true" />
);

export const CategorySwatch: FC<{ category: EdgeCategory }> = ({ category }) => (
  <span className={`cx-swatch is-${category}`} aria-hidden="true" />
);

const ScoreBar: FC<{ score: number; label?: string }> = ({ score, label = "Similarity" }) => (
  <span className="cx-score" title={`${label} ${score.toFixed(2)} (stored score, 0 to 1)`}>
    <span className="cx-score-track">
      <span className="cx-score-fill" style={{ width: `${Math.round(Math.max(0, Math.min(1, score)) * 100)}%` }} />
    </span>
    <span className="cx-score-value">{score.toFixed(2)}</span>
  </span>
);

const Section: FC<{ title: string; count?: number; children: ReactNode }> = ({ title, count, children }) => (
  <section className="cx-section">
    <h4 className="cx-section-title">
      {title}
      {count !== undefined && <span className="cx-count">{count}</span>}
    </h4>
    {children}
  </section>
);

interface SuggestionActionsProps {
  edge: GraphEdge;
  onDecide: (edge: GraphEdge, accept: boolean, relationType: string) => Promise<void>;
}

const SuggestionActions: FC<SuggestionActionsProps> = ({ edge, onDecide }) => {
  const [relation, setRelation] = useState("related_to");
  const [busy, setBusy] = useState(false);
  const run = async (accept: boolean) => {
    setBusy(true);
    try {
      await onDecide(edge, accept, relation);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cx-suggestion-actions">
      <select
        className="cx-select"
        value={relation}
        onChange={(event) => setRelation(event.target.value)}
        aria-label="Save as relationship type"
        disabled={busy}
      >
        {RELATION_TYPES.map((type) => (
          <option key={type.value} value={type.value}>
            {type.label}
          </option>
        ))}
      </select>
      <button type="button" className="cx-btn is-primary" disabled={busy} onClick={() => void run(true)}>
        <Check size={13} aria-hidden="true" /> Accept
      </button>
      <button type="button" className="cx-btn" disabled={busy} onClick={() => void run(false)}>
        Dismiss
      </button>
    </div>
  );
};

/** Evidence for a meaning suggestion, loaded on demand. */
const SemanticWhy: FC<{ edge: GraphEdge; titleOf: (id: string) => string }> = ({ edge, titleOf }) => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ loading: boolean; data: SemanticLinkExplanation | null; error: string | null }>({
    loading: false,
    data: null,
    error: null,
  });

  useEffect(() => {
    setOpen(false);
    setState({ loading: false, data: null, error: null });
  }, [edge.id]);

  const load = async () => {
    setOpen((value) => !value);
    if (state.data || state.loading) return;
    setState({ loading: true, data: null, error: null });
    try {
      setState({ loading: false, data: await explainSemanticLink(edge.source, edge.target), error: null });
    } catch (error) {
      setState({ loading: false, data: null, error: String(error) });
    }
  };

  const data = state.data;
  return (
    <div className="cx-why">
      <button type="button" className="cx-link-btn" onClick={() => void load()} aria-expanded={open}>
        {open ? "Hide why" : "Why suggested?"}
      </button>
      {open && (
        <div className="cx-why-body">
          {state.loading && <p className="cx-muted">Reading the stored passages…</p>}
          {state.error && <p className="cx-muted">Could not read the stored passages: {state.error}</p>}
          {!state.loading && !state.error && !data && (
            <p className="cx-muted">Passage details are available in the desktop app.</p>
          )}
          {data && (
            <>
              <p className="cx-muted">
                The local meaning model compares passages of both notes. These are the two closest
                {data.best_similarity !== null ? ` (similarity ${data.best_similarity.toFixed(2)})` : ""}.
              </p>
              {[
                { id: edge.source, passage: data.from_passage, indexed: data.from_indexed, current: data.from_current },
                { id: edge.target, passage: data.to_passage, indexed: data.to_indexed, current: data.to_current },
              ].map((side) => (
                <figure key={side.id} className="cx-passage">
                  <figcaption>{titleOf(side.id)}</figcaption>
                  {side.passage ? (
                    <blockquote>{side.passage}</blockquote>
                  ) : (
                    <p className="cx-muted">
                      {!side.indexed
                        ? "Not indexed yet."
                        : !side.current
                          ? "This note changed after it was indexed, so the passage is not shown."
                          : "The closest passage is inside a long paragraph that was split for indexing, so it cannot be shown exactly."}
                    </p>
                  )}
                </figure>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
};

function originLine(edge: GraphEdge, category: EdgeCategory): string | null {
  if (category === "explicit") {
    if (edge.origin === "auto_link") return "Linked automatically because one note names the other.";
    return "Saved link.";
  }
  if (category === "accepted_semantic") return "Accepted from a similar-meaning suggestion.";
  if (category === "accepted_lexical") return "Accepted from a suggested link.";
  return null;
}

// ---------------------------------------------------------------------------

export interface NodeInspectorProps {
  node: GraphNode;
  edges: GraphEdge[];
  nodesById: Map<string, GraphNode>;
  islandSize: number;
  availability: SuggestionAvailability;
  semanticThreshold: number;
  /** Reach and ranking for pending suggestions, keyed by edge id. */
  insights?: Map<string, SuggestionInsight>;
  /** Set when this note alone holds parts of its island together. */
  keystone?: Keystone | null;
  islandName?: string | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onGoTo: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onFocus: (id: string) => void;
  onPathFrom: (id: string) => void;
  onIsolateIsland: (id: string) => void;
  onArrangeIsland: (id: string) => void;
  onDecide: (edge: GraphEdge, accept: boolean, relationType: string) => Promise<void>;
}

export const NodeInspector: FC<NodeInspectorProps> = (props) => {
  const { node, edges, nodesById, availability, insights } = props;
  const kind = nodeKind(node);
  const titleOf = (id: string) => nodesById.get(id)?.title || "Untitled note";

  const { confirmed, suggestions } = useMemo(() => {
    const incident = edges.filter((edge) => edge.source === node.id || edge.target === node.id);
    const confirmedList = incident.filter((edge) => isConfirmedCategory(classifyEdge(edge)));
    const suggestionList = incident
      .filter((edge) => {
        const category = classifyEdge(edge);
        return (category === "semantic" && availability.semantic) || (category === "suggestion" && availability.lexical);
      })
      // Links that would add something new come first, then by score.
      .sort((a, b) => {
        const va = insights?.get(a.id)?.value ?? -1;
        const vb = insights?.get(b.id)?.value ?? -1;
        return vb - va || (edgeScore(b) ?? 0) - (edgeScore(a) ?? 0);
      });
    return { confirmed: confirmedList, suggestions: suggestionList };
  }, [edges, node.id, availability, insights]);

  const created = formatDate(node.created_at);
  const updated = formatDate(node.updated_at);

  return (
    <aside className="cx-inspector" role="region" aria-label="Note details">
      <header className="cx-inspector-head">
        <span className="cx-badge">
          <KindGlyph kind={kind} /> {KIND_INFO[kind].label}
        </span>
        <button type="button" className="cx-icon-btn" onClick={props.onClose} title="Close (Esc)" aria-label="Close details">
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <h3 className="cx-inspector-title">{node.title || "Untitled note"}</h3>
      <p className="cx-meta">
        {[created && `Created ${created}`, updated && updated !== created && `Edited ${updated}`].filter(Boolean).join(" · ")}
      </p>
      {node.preview && <p className="cx-preview">{stripMarkdownPreview(node.preview)}</p>}
      {node.tags.length > 0 && (
        <div className="cx-tags">
          {node.tags.slice(0, 8).map((tag) => (
            <span key={tag} className="cx-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}

      <div className="cx-actions">
        <button type="button" className="cx-btn is-primary" onClick={() => props.onOpen(node.id)}>
          <ExternalLink size={13} aria-hidden="true" /> Open note
        </button>
        <button type="button" className="cx-btn" onClick={() => props.onFocus(node.id)} title="Show this note and its neighbours">
          <Focus size={13} aria-hidden="true" /> Focus
        </button>
        <button type="button" className="cx-btn" onClick={() => props.onPathFrom(node.id)} title="Find how this note connects to another">
          <Route size={13} aria-hidden="true" /> Path
        </button>
      </div>
      {props.islandSize > 1 ? (
        <div className="cx-island-row">
          <span className="cx-muted">
            {props.islandName && props.islandName !== (node.title || "Untitled note")
              ? `In “${props.islandName}”, ${props.islandSize} notes`
              : `Island of ${props.islandSize} linked notes`}
          </span>
          <span className="cx-island-actions">
            <button type="button" className="cx-link-btn" onClick={() => props.onIsolateIsland(node.id)}>
              <Network size={12} aria-hidden="true" /> Show only
            </button>
            <button type="button" className="cx-link-btn" onClick={() => props.onArrangeIsland(node.id)} title="Lay out this island again; nothing else moves">
              <Wand2 size={12} aria-hidden="true" /> Arrange
            </button>
          </span>
        </div>
      ) : (
        <p className="cx-muted cx-island-row">Not linked to any note yet.</p>
      )}
      {props.keystone && (
        <p className="cx-keystone-note">
          Holds its island together: without it, the notes split into {describeKeystoneGroups(props.keystone.parts)}.
        </p>
      )}

      <Section title="Linked notes" count={confirmed.length}>
        {confirmed.length === 0 ? (
          <p className="cx-muted">No saved links or mentions.</p>
        ) : (
          <ul className="cx-list">
            {confirmed.map((edge) => {
              const category = classifyEdge(edge);
              const outgoing = edge.source === node.id;
              const other = outgoing ? edge.target : edge.source;
              const meta = getRelationMeta(edge.relation_type);
              const relation =
                category === "mention" ? (outgoing ? "Mentions" : "Mentioned by") : outgoing ? meta.outgoingLabel : meta.incomingLabel;
              return (
                <li key={edge.id} className="cx-list-row">
                  <CategorySwatch category={category} />
                  <button type="button" className="cx-row-main" onClick={() => props.onGoTo(other)} title={`Go to ${titleOf(other)}`}>
                    <span className="cx-row-relation">{relation}</span>
                    <span className="cx-row-title">{titleOf(other)}</span>
                  </button>
                  <button type="button" className="cx-icon-btn is-small" onClick={() => props.onSelectEdge(edge.id)} title="Inspect this link" aria-label="Inspect this link">
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {(availability.semantic || availability.lexical) && (
        <Section title="Suggestions" count={suggestions.length}>
          {suggestions.length === 0 ? (
            <p className="cx-muted">No pending suggestions for this note.</p>
          ) : (
            <ul className="cx-list">
              {suggestions.map((edge) => {
                const category = classifyEdge(edge);
                const other = edge.source === node.id ? edge.target : edge.source;
                const score = edgeScore(edge);
                const hidden = category === "semantic" && score !== null && score < props.semanticThreshold;
                const insight = insights?.get(edge.id);
                return (
                  <li key={edge.id} className={`cx-suggestion ${hidden ? "is-below" : ""}`}>
                    <div className="cx-list-row">
                      <CategorySwatch category={category} />
                      <button type="button" className="cx-row-main" onClick={() => props.onGoTo(other)}>
                        <span className="cx-row-relation">
                          {category === "semantic" ? "Similar meaning" : edge.description || "Suggested"}
                          {hidden && " · below threshold"}
                        </span>
                        <span className="cx-row-title">{titleOf(other)}</span>
                        {insight && (
                          <span className={`cx-reach is-${insight.reach}`}>{describeReach(insight)}</span>
                        )}
                      </button>
                      {category === "semantic" && score !== null && <ScoreBar score={score} />}
                    </div>
                    {category === "semantic" && <SemanticWhy edge={edge} titleOf={titleOf} />}
                    <SuggestionActions edge={edge} onDecide={props.onDecide} />
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      )}
    </aside>
  );
};

// ---------------------------------------------------------------------------

export interface EdgeInspectorProps {
  edge: GraphEdge;
  nodesById: Map<string, GraphNode>;
  onClose: () => void;
  onOpen: (id: string) => void;
  onGoTo: (id: string) => void;
  onDecide: (edge: GraphEdge, accept: boolean, relationType: string) => Promise<void>;
}

export const EdgeInspector: FC<EdgeInspectorProps> = ({ edge, nodesById, onClose, onOpen, onGoTo, onDecide }) => {
  const category = classifyEdge(edge);
  const info = CATEGORY_INFO[category];
  const titleOf = (id: string) => nodesById.get(id)?.title || "Untitled note";
  const score = edgeScore(edge);
  const relation =
    category === "mention" ? "mentions" : info.confirmed ? getRelationMeta(edge.relation_type).label : "may relate to";
  const created = formatDate(edge.created_at);

  return (
    <aside className="cx-inspector" role="region" aria-label="Link details">
      <header className="cx-inspector-head">
        <span className={`cx-badge ${info.confirmed ? "" : "is-pending"}`}>
          <CategorySwatch category={category} /> {info.label}
        </span>
        <button type="button" className="cx-icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close details">
          <X size={15} aria-hidden="true" />
        </button>
      </header>

      <div className="cx-flow">
        <button type="button" className="cx-flow-node" onClick={() => onGoTo(edge.source)}>
          {titleOf(edge.source)}
        </button>
        <span className="cx-flow-relation">
          {relation}
          {info.confirmed && category !== "mention" ? <ArrowRight size={12} aria-hidden="true" /> : <ArrowLeftRight size={12} aria-hidden="true" />}
        </span>
        <button type="button" className="cx-flow-node" onClick={() => onGoTo(edge.target)}>
          {titleOf(edge.target)}
        </button>
      </div>

      <p className="cx-muted">{originLine(edge, category) ?? info.description}</p>
      {category === "suggestion" && edge.description && (
        <p className="cx-reason">
          Reason: <strong>{edge.description}</strong>
        </p>
      )}
      {score !== null && (category === "semantic" || category === "accepted_semantic") && (
        <div className="cx-score-row">
          <span>Similarity</span>
          <ScoreBar score={score} />
        </div>
      )}
      {info.confirmed && edge.description && !edge.description.startsWith("Auto-linked") && (
        <p className="cx-reason">“{edge.description}”</p>
      )}
      {created && (
        <p className="cx-meta">
          {info.confirmed ? "Saved" : "Suggested"} {created}
        </p>
      )}
      {category === "semantic" && <SemanticWhy edge={edge} titleOf={titleOf} />}

      {info.confirmed ? (
        <div className="cx-actions">
          <button type="button" className="cx-btn" onClick={() => onOpen(edge.source)}>
            Open {truncate(titleOf(edge.source))}
          </button>
          <button type="button" className="cx-btn" onClick={() => onOpen(edge.target)}>
            Open {truncate(titleOf(edge.target))}
          </button>
        </div>
      ) : (
        <SuggestionActions edge={edge} onDecide={onDecide} />
      )}
    </aside>
  );
};

function truncate(text: string, max = 18) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// ---------------------------------------------------------------------------

export interface PathInspectorProps {
  from: string | null;
  to: string | null;
  routes: ExplicitPath[];
  routeIndex: number;
  edges: GraphEdge[];
  nodesById: Map<string, GraphNode>;
  sameIsland: boolean;
  picking: "from" | "to" | null;
  onPick: (end: "from" | "to") => void;
  onSwap: () => void;
  onRoute: (index: number) => void;
  onGoTo: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onClose: () => void;
}

export const PathInspector: FC<PathInspectorProps> = (props) => {
  const { from, to, routes, nodesById } = props;
  const titleOf = (id: string) => nodesById.get(id)?.title || "Untitled note";
  const route = routes[props.routeIndex] ?? null;
  const direct = from && to ? findSuggestionsBetween(props.edges, from, to) : [];

  const endButton = (end: "from" | "to", id: string | null) => (
    <button
      type="button"
      className={`cx-path-end ${props.picking === end ? "is-picking" : ""}`}
      onClick={() => props.onPick(end)}
      aria-pressed={props.picking === end}
      title={props.picking === end ? "Click a note on the canvas, or search" : "Choose this end"}
    >
      <span className="cx-path-end-label">{end === "from" ? "From" : "To"}</span>
      <span className="cx-path-end-title">{id ? titleOf(id) : props.picking === end ? "Click a note…" : "Not chosen"}</span>
    </button>
  );

  return (
    <aside className="cx-inspector" role="region" aria-label="Path between notes">
      <header className="cx-inspector-head">
        <span className="cx-badge">
          <Route size={12} aria-hidden="true" /> Path
        </span>
        <button type="button" className="cx-icon-btn" onClick={props.onClose} title="Back to Atlas (Esc)" aria-label="Close path">
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="cx-path-ends">
        {endButton("from", from)}
        <button type="button" className="cx-icon-btn" onClick={props.onSwap} title="Swap ends" aria-label="Swap ends" disabled={!from || !to}>
          <ArrowLeftRight size={14} aria-hidden="true" />
        </button>
        {endButton("to", to)}
      </div>

      {from && to && route && (
        <>
          <p className="cx-path-summary">
            {route.edges.length === 1
              ? "Directly linked."
              : `Linked through ${route.edges.length - 1} other ${route.edges.length - 1 === 1 ? "note" : "notes"}.`}
            {routes.length > 1 && ` ${routes.length} routes found.`}
          </p>
          {routes.length > 1 && (
            <div className="cx-segmented is-small" role="tablist" aria-label="Routes">
              {routes.map((candidate, index) => (
                <button
                  key={candidate.nodeIds.join(">")}
                  type="button"
                  role="tab"
                  aria-selected={index === props.routeIndex}
                  className={index === props.routeIndex ? "is-active" : ""}
                  onClick={() => props.onRoute(index)}
                >
                  Route {index + 1} · {candidate.edges.length} {candidate.edges.length === 1 ? "step" : "steps"}
                </button>
              ))}
            </div>
          )}
          <ol className="cx-steps">
            {route.nodeIds.map((id, index) => {
              const edge = route.edges[index];
              const next = route.nodeIds[index + 1];
              const category = edge ? classifyEdge(edge) : null;
              const forward = edge ? edge.source === id : true;
              const meta = edge ? getRelationMeta(edge.relation_type) : null;
              const relation =
                category === "mention"
                  ? forward
                    ? "mentions"
                    : "mentioned by"
                  : meta
                    ? (forward ? meta.outgoingLabel : meta.incomingLabel).toLowerCase()
                    : "";
              return (
                <li key={`${id}-${index}`}>
                  <button type="button" className="cx-step-node" onClick={() => props.onGoTo(id)}>
                    {titleOf(id)}
                  </button>
                  {edge && next && (
                    <button type="button" className="cx-step-edge" onClick={() => props.onSelectEdge(edge.id)}>
                      {category && <CategorySwatch category={category} />} {relation}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}

      {from && to && !route && (
        <div className="cx-empty-block">
          <p>
            <strong>No saved path.</strong>{" "}
            {props.sameIsland
              ? "These notes are linked only through notes hidden by your filters."
              : "These notes are on separate islands: no chain of saved links or mentions connects them."}
          </p>
          {direct.length > 0 && (
            <div className="cx-section">
              <p className="cx-muted">Separately, there is a pending suggestion between them. It is not a path until you accept it.</p>
              <ul className="cx-list">
                {direct.map((edge) => {
                  const category = classifyEdge(edge);
                  const score = edgeScore(edge);
                  return (
                    <li key={edge.id} className="cx-list-row">
                      <CategorySwatch category={category} />
                      <button type="button" className="cx-row-main" onClick={() => props.onSelectEdge(edge.id)}>
                        <span className="cx-row-relation">{CATEGORY_INFO[category].label}</span>
                        <span className="cx-row-title">Inspect suggestion</span>
                      </button>
                      {score !== null && category === "semantic" && <ScoreBar score={score} />}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {(!from || !to) && <p className="cx-muted">Choose two notes to see how saved links connect them. Suggestions are never used to build a path.</p>}
    </aside>
  );
};
