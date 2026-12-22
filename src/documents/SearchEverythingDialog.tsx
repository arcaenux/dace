import { Search, X } from "lucide-react";
import { FC, KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useDismissable } from "../core/useDismissable.ts";
import { useSettings } from "../settings/SettingsContext.tsx";
import { searchEverything, type SearchResult } from "./documentTextApi.ts";
import { groupSearchResults, splitMarkedExcerpt } from "./searchModel.ts";

interface SearchEverythingDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectResult: (result: SearchResult, query: string) => void;
}

function MarkedExcerpt({ text }: { text: string }) {
  return (
    <span>
      {splitMarkedExcerpt(text).map((part, index) => {
        return part.marked ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>;
      })}
    </span>
  );
}

export const SearchEverythingDialog: FC<SearchEverythingDialogProps> = ({
  isOpen,
  onClose,
  onSelectResult,
}) => {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [byMeaning, setByMeaning] = useState(false);
  const { settings } = useSettings();
  const meaningSearchEnabled = settings.extras.relatedByMeaning;
  const effectiveByMeaning = byMeaning && meaningSearchEnabled;
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  useDismissable(isOpen, onClose, panelRef, { group: "workspace-overlay" });

  const grouped = useMemo(() => groupSearchResults(results), [results]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setResults([]);
    setSelectedIndex(0);
    setByMeaning(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [isOpen]);

  useEffect(() => {
    if (!meaningSearchEnabled) setByMeaning(false);
  }, [meaningSearchEnabled]);

  useEffect(() => {
    if (!isOpen || !query.trim()) {
      setResults([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void searchEverything(query, effectiveByMeaning).then((found) => {
        if (cancelled) return;
        setResults(found);
        setSelectedIndex(0);
      }).catch((error) => {
        if (!cancelled) {
          console.error("[Dace] Search failed:", error);
          setResults([]);
        }
      }).finally(() => {
        if (!cancelled) setLoading(false);
      });
    }, 70);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, query, effectiveByMeaning]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const flatResults = grouped.flatMap((group) => group.items);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown" && flatResults.length) {
      event.preventDefault();
      setSelectedIndex((index) => (index + 1) % flatResults.length);
    } else if (event.key === "ArrowUp" && flatResults.length) {
      event.preventDefault();
      setSelectedIndex((index) => (index <= 0 ? flatResults.length - 1 : index - 1));
    } else if (event.key === "Home" && flatResults.length) {
      event.preventDefault();
      setSelectedIndex(0);
    } else if (event.key === "End" && flatResults.length) {
      event.preventDefault();
      setSelectedIndex(flatResults.length - 1);
    } else if (event.key === "Enter" && flatResults[selectedIndex]) {
      event.preventDefault();
      onSelectResult(flatResults[selectedIndex], query.trim());
    }
  };

  if (!isOpen) return null;
  let itemIndex = 0;

  return (
    <div className="overlay-backdrop search-everything-backdrop" role="dialog" aria-modal="true" aria-label="Search everything" onClick={onClose}>
      <div className="search-everything-panel" ref={panelRef} onClick={(event) => event.stopPropagation()}>
        <div className="search-everything-input-row">
          <Search size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search documents, notes and highlights"
            aria-label="Search everything"
            aria-controls="search-everything-results"
            aria-activedescendant={flatResults[selectedIndex] ? `global-search-result-${flatResults[selectedIndex].id}` : undefined}
          />
          <button type="button" className="search-everything-close" onClick={onClose} aria-label="Close search">
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <div id="search-everything-results" className="search-everything-results" role="listbox" aria-label="Search results">
          {!query.trim() && <div className="search-everything-empty">Search across your library</div>}
          {loading && <div className="search-everything-empty" role="status">Searching…</div>}
          {!loading && query.trim() && flatResults.length === 0 && (
            <div className="search-everything-empty">No results found</div>
          )}
          {grouped.map((group) => (
            <section className="search-everything-group" key={group.category} aria-label={group.label}>
              <h2>{group.label}</h2>
              {group.items.map((result) => {
                const index = itemIndex++;
                const selected = index === selectedIndex;
                return (
                  <button
                    type="button"
                    id={`global-search-result-${result.id}`}
                    key={`${result.category}:${result.id}`}
                    ref={selected ? selectedRef : undefined}
                    role="option"
                    aria-selected={selected}
                    className={`search-everything-result${selected ? " selected" : ""}`}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => onSelectResult(result, query.trim())}
                  >
                    <span className="search-everything-result-heading">
                      <span className="search-everything-result-title">{result.title}</span>
                      <span className="search-everything-result-subtitle">{result.subtitle}</span>
                    </span>
                    <span className="search-everything-result-excerpt"><MarkedExcerpt text={result.excerpt} /></span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>
        <footer className="search-everything-footer">
          {meaningSearchEnabled && (
            <label><input type="checkbox" checked={byMeaning} onChange={(event) => setByMeaning(event.target.checked)} /> by meaning</label>
          )}
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>Enter</kbd> open</span>
          <span><kbd>Esc</kbd> close</span>
        </footer>
      </div>
    </div>
  );
};
