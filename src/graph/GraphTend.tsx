import { useState, type FC, type ReactNode } from "react";
import { ArrowRight, Check, X } from "lucide-react";
import type { GraphEdge, GraphNode } from "../knowledge/types.ts";
import { classifyEdge, type SuggestionAvailability } from "./graphModel.ts";
import { describeKeystoneGroups, describeReach, type GraphInsights, type SuggestionInsight } from "./graphInsights.ts";
import { CategorySwatch } from "./GraphInspector.tsx";

/**
 * Tend: the map turned into a short list of things worth doing next.
 * Connections that would add something new, notes not part of anything yet,
 * notes that hold an island together, and islands that keep being suggested
 * together. Everything comes from saved links and stored suggestion scores.
 */

const LIMIT = 6;

interface GraphTendProps {
  insights: GraphInsights;
  nodesById: Map<string, GraphNode>;
  availability: SuggestionAvailability;
  onClose: () => void;
  onGoTo: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onDecide: (edge: GraphEdge, accept: boolean, relationType: string) => Promise<void>;
}

const Group: FC<{ title: string; hint: string; count: number; children: ReactNode }> = ({ title, hint, count, children }) => (
  <section className="cx-section cx-tend-group">
    <h4 className="cx-section-title">
      {title}
      <span className="cx-count">{count}</span>
    </h4>
    <p className="cx-hint">{hint}</p>
    {children}
  </section>
);

const More: FC<{ total: number; shown: number; onMore: () => void }> = ({ total, shown, onMore }) =>
  total > shown ? (
    <button type="button" className="cx-link-btn cx-tend-more" onClick={onMore}>
      Show {Math.min(LIMIT, total - shown)} more
    </button>
  ) : null;

export const GraphTend: FC<GraphTendProps> = ({ insights, nodesById, availability, onClose, onGoTo, onSelectEdge, onDecide }) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [shown, setShown] = useState({ bridges: LIMIT, orphans: LIMIT, keystones: LIMIT, related: LIMIT });
  const titleOf = (id: string) => nodesById.get(id)?.title?.trim() || "Untitled note";
  const suggestionsOn = availability.semantic || availability.lexical;

  const decide = async (item: SuggestionInsight, accept: boolean) => {
    setBusy(item.edge.id);
    try {
      await onDecide(item.edge, accept, "related_to");
    } finally {
      setBusy(null);
    }
  };

  const bridgeRow = (item: SuggestionInsight) => (
    <li key={item.edge.id} className="cx-tend-row">
      <CategorySwatch category={classifyEdge(item.edge)} />
      <button type="button" className="cx-row-main" onClick={() => onSelectEdge(item.edge.id)} title="Inspect this suggestion">
        <span className="cx-row-title">
          {titleOf(item.edge.source)} <span className="cx-muted">and</span> {titleOf(item.edge.target)}
        </span>
        <span className={`cx-reach is-${item.reach}`}>
          {describeReach(item)}
          {item.score !== null && ` · ${item.score.toFixed(2)}`}
        </span>
      </button>
      <span className="cx-tend-actions">
        <button
          type="button"
          className="cx-icon-btn is-small"
          disabled={busy === item.edge.id}
          onClick={() => void decide(item, true)}
          title="Save as a Related to link"
          aria-label={`Link ${titleOf(item.edge.source)} and ${titleOf(item.edge.target)}`}
        >
          <Check size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="cx-icon-btn is-small"
          disabled={busy === item.edge.id}
          onClick={() => void decide(item, false)}
          title="Dismiss this suggestion"
          aria-label="Dismiss this suggestion"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </span>
    </li>
  );

  const { bridges, orphans, keystones, relatedIslands } = insights;
  const nothing = bridges.length === 0 && orphans.length === 0 && keystones.length === 0 && relatedIslands.length === 0;

  return (
    <aside className="cx-inspector cx-tend" role="region" aria-label="Tend your notes">
      <header className="cx-inspector-head">
        <span className="cx-badge">Tend</span>
        <button type="button" className="cx-icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close Tend">
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      <h3 className="cx-inspector-title">What to connect next</h3>
      <p className="cx-muted">
        Built from your saved links and stored suggestions. Links between ideas that are far apart are the ones most likely to teach you
        something.
      </p>

      {nothing && <p className="cx-muted cx-tend-empty">Nothing to tend right now. Every note is linked and no suggestion would join separate ideas.</p>}

      {suggestionsOn && bridges.length > 0 && (
        <Group title="Missing bridges" count={bridges.length} hint="Suggestions that would join separate islands, or notes three or more steps apart.">
          <ul className="cx-list">{bridges.slice(0, shown.bridges).map(bridgeRow)}</ul>
          <More total={bridges.length} shown={shown.bridges} onMore={() => setShown((s) => ({ ...s, bridges: s.bridges + LIMIT }))} />
        </Group>
      )}

      {orphans.length > 0 && (
        <Group title="Not linked yet" count={orphans.length} hint="Notes outside every island. A note with no links is easy to lose.">
          <ul className="cx-list">
            {orphans.slice(0, shown.orphans).map(({ id, best }) => {
              const other = best ? (best.edge.source === id ? best.edge.target : best.edge.source) : null;
              return (
                <li key={id} className="cx-tend-row">
                  <button type="button" className="cx-row-main" onClick={() => onGoTo(id)} title={`Go to ${titleOf(id)}`}>
                    <span className="cx-row-title">{titleOf(id)}</span>
                    <span className="cx-row-relation">{other ? `Could link to ${titleOf(other)}` : "No suggestion yet"}</span>
                  </button>
                  {best && (
                    <button
                      type="button"
                      className="cx-icon-btn is-small"
                      onClick={() => onSelectEdge(best.edge.id)}
                      title="Inspect the suggestion"
                      aria-label="Inspect the suggestion"
                    >
                      <ArrowRight size={13} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <More total={orphans.length} shown={shown.orphans} onMore={() => setShown((s) => ({ ...s, orphans: s.orphans + LIMIT }))} />
        </Group>
      )}

      {keystones.length > 0 && (
        <Group title="Keystone notes" count={keystones.length} hint="Each one alone holds parts of an island together. Worth keeping clear and well linked.">
          <ul className="cx-list">
            {keystones.slice(0, shown.keystones).map((keystone) => (
              <li key={keystone.id} className="cx-tend-row">
                <button type="button" className="cx-row-main" onClick={() => onGoTo(keystone.id)} title={`Go to ${titleOf(keystone.id)}`}>
                  <span className="cx-row-title">{titleOf(keystone.id)}</span>
                  <span className="cx-row-relation">Holds together {describeKeystoneGroups(keystone.parts)}</span>
                </button>
              </li>
            ))}
          </ul>
          <More total={keystones.length} shown={shown.keystones} onMore={() => setShown((s) => ({ ...s, keystones: s.keystones + LIMIT }))} />
        </Group>
      )}

      {suggestionsOn && relatedIslands.length > 0 && (
        <Group title="Islands that may belong together" count={relatedIslands.length} hint="Separate islands with suggestions between them.">
          <ul className="cx-list">
            {relatedIslands.slice(0, shown.related).map((pair) => (
              <li key={`${pair.a.key}|${pair.b.key}`} className="cx-tend-row">
                <button
                  type="button"
                  className="cx-row-main"
                  onClick={() => onSelectEdge(pair.suggestions[0].edge.id)}
                  title="Inspect the strongest suggestion between them"
                >
                  <span className="cx-row-title">
                    {pair.a.title} <span className="cx-muted">and</span> {pair.b.title}
                  </span>
                  <span className="cx-row-relation">
                    {pair.suggestions.length} {pair.suggestions.length === 1 ? "suggestion" : "suggestions"} between {pair.a.ids.length} and{" "}
                    {pair.b.ids.length} notes
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <More total={relatedIslands.length} shown={shown.related} onMore={() => setShown((s) => ({ ...s, related: s.related + LIMIT }))} />
        </Group>
      )}

      {!suggestionsOn && (
        <p className="cx-hint">Link suggestions are off in Settings, so only unlinked and keystone notes are listed.</p>
      )}
    </aside>
  );
};
