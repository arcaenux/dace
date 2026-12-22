import type { FC } from "react";
import { X } from "lucide-react";
import { RELATION_TYPES } from "../knowledge/relationshipConstants.ts";
import {
  DEFAULT_GRAPH_FILTERS,
  NODE_KINDS,
  type EdgeCategory,
  type GraphFilters,
  type RelationshipView,
  type SuggestionAvailability,
} from "./graphModel.ts";
import { CATEGORY_INFO, KIND_INFO } from "./graphTheme.ts";
import { CategorySwatch } from "./GraphInspector.tsx";

/** Filters and legend in one place: each line style is shown next to its switch. */

interface GraphViewPanelProps {
  filters: GraphFilters;
  availability: SuggestionAvailability;
  belowThreshold: number;
  counts: Record<EdgeCategory, number>;
  onChange: (filters: GraphFilters) => void;
  onClose: () => void;
}

const VIEWS: Array<{ value: RelationshipView; label: string }> = [
  { value: "all", label: "All" },
  { value: "confirmed", label: "Saved only" },
  { value: "suggested", label: "Suggestions only" },
];

const SAVED: EdgeCategory[] = ["explicit", "mention", "accepted_semantic", "accepted_lexical"];
const SUGGESTED: EdgeCategory[] = ["semantic", "suggestion"];

export const GraphViewPanel: FC<GraphViewPanelProps> = ({ filters, availability, belowThreshold, counts, onChange, onClose }) => {
  const set = (patch: Partial<GraphFilters>) => onChange({ ...filters, ...patch });
  const toggleCategory = (category: EdgeCategory) =>
    set({ categories: { ...filters.categories, [category]: !filters.categories[category] } });

  const categoryRow = (category: EdgeCategory) => {
    const unavailable =
      (category === "semantic" && !availability.semantic) || (category === "suggestion" && !availability.lexical);
    return (
      <label key={category} className={`cx-check ${unavailable ? "is-disabled" : ""}`} title={CATEGORY_INFO[category].description}>
        <input
          type="checkbox"
          checked={filters.categories[category] && !unavailable}
          disabled={unavailable}
          onChange={() => toggleCategory(category)}
        />
        <CategorySwatch category={category} />
        <span className="cx-check-label">{CATEGORY_INFO[category].label}</span>
        <span className="cx-count">{unavailable ? "off" : counts[category]}</span>
      </label>
    );
  };

  return (
    <div className="cx-popover cx-view-panel" role="dialog" aria-label="View options">
      <header className="cx-popover-head">
        <span>View</span>
        <button type="button" className="cx-icon-btn" onClick={onClose} aria-label="Close view options">
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <div className="cx-field">
        <span className="cx-field-label">Show</span>
        <div className="cx-segmented" role="radiogroup" aria-label="Which links to show">
          {VIEWS.map((view) => (
            <button
              key={view.value}
              type="button"
              role="radio"
              aria-checked={filters.relationshipView === view.value}
              className={filters.relationshipView === view.value ? "is-active" : ""}
              onClick={() => set({ relationshipView: view.value })}
            >
              {view.label}
            </button>
          ))}
        </div>
      </div>

      <div className="cx-field">
        <span className="cx-field-label">Saved links</span>
        {SAVED.map(categoryRow)}
      </div>

      <div className="cx-field">
        <span className="cx-field-label">Suggestions · not saved</span>
        {SUGGESTED.map(categoryRow)}
        {!availability.semantic && <p className="cx-hint">Turn on Related by meaning in Settings to see similar-meaning suggestions.</p>}
      </div>

      <div className={`cx-field ${availability.semantic ? "" : "is-disabled"}`}>
        <label className="cx-field-label" htmlFor="cx-threshold">
          Minimum similarity <span className="cx-field-value">{filters.semanticThreshold.toFixed(2)}</span>
        </label>
        <input
          id="cx-threshold"
          className="cx-range"
          type="range"
          min={0.3}
          max={0.95}
          step={0.05}
          value={filters.semanticThreshold}
          disabled={!availability.semantic}
          onChange={(event) => set({ semanticThreshold: Number(event.target.value) })}
        />
        <p className="cx-hint">
          {belowThreshold > 0
            ? `${belowThreshold} weaker ${belowThreshold === 1 ? "suggestion is" : "suggestions are"} hidden.`
            : "Scores are the stored similarity between the closest passages."}
        </p>
      </div>

      <div className="cx-field">
        <label className="cx-field-label" htmlFor="cx-relation">
          Relationship type
        </label>
        <select
          id="cx-relation"
          className="cx-select"
          value={filters.relationType}
          onChange={(event) => set({ relationType: event.target.value })}
        >
          <option value="all">All types</option>
          {RELATION_TYPES.map((type) => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
      </div>

      <div className="cx-field">
        <span className="cx-field-label">Notes</span>
        <div className="cx-kind-grid">
          {NODE_KINDS.map((kind) => (
            <label key={kind} className="cx-check">
              <input
                type="checkbox"
                checked={filters.nodeKinds[kind]}
                onChange={() => set({ nodeKinds: { ...filters.nodeKinds, [kind]: !filters.nodeKinds[kind] } })}
              />
              <span className={`cx-kind-glyph is-${KIND_INFO[kind].shape}`} aria-hidden="true" />
              <span className="cx-check-label">{KIND_INFO[kind].plural}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="cx-field cx-field-inline">
        <label className="cx-check">
          <input type="checkbox" checked={filters.showEdges} onChange={() => set({ showEdges: !filters.showEdges })} />
          <span className="cx-check-label">Show lines</span>
        </label>
        <button type="button" className="cx-link-btn" onClick={() => onChange(DEFAULT_GRAPH_FILTERS)}>
          Reset view
        </button>
      </div>
    </div>
  );
};
