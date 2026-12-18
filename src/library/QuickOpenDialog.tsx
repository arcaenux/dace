import { FC, useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { attachmentDisplayTitle, type LibrarySource } from "../attachments/types.ts";
import type { CollectionWithSources } from "../attachments/collectionTypes.ts";
import { collectionPathsForSource, matchesText } from "../documents/documentTree.ts";
import { compactProgress, documentTypeLabel } from "../documents/documentFormat.ts";

interface QuickOpenDialogProps {
  isOpen: boolean;
  sources: LibrarySource[];
  collections: CollectionWithSources[];
  onClose: () => void;
  onOpenSource: (attachmentId: string) => void;
}

export const QuickOpenDialog: FC<QuickOpenDialogProps> = ({
  isOpen,
  sources,
  collections,
  onClose,
  onOpenSource,
}) => {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setActiveIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [isOpen]);

  const filtered = useMemo(
    () =>
      sources
        .map((source) => ({ source, paths: collectionPathsForSource(collections, source.id) }))
        .filter(({ source, paths }) =>
          matchesText(
            [source.title, source.author ?? "", source.file_name, ...paths].join(" "),
            query
          )
        )
        .slice(0, 30),
    [sources, collections, query]
  );

  useEffect(() => { setActiveIndex(0); }, [query]);

  if (!isOpen) return null;

  const open = (source: LibrarySource) => {
    onOpenSource(source.id);
    onClose();
  };

  return (
    <div className="overlay-backdrop" role="dialog" aria-modal="true" aria-label="Quick open document" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="quick-open-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="quick-open-search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Open a document by title, author or group"
            aria-label="Quick open document"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, filtered.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); }
              else if (e.key === "Enter") {
                e.preventDefault();
                const item = filtered[activeIndex];
                if (item) open(item.source);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="quick-open-list" role="listbox" aria-label="Documents">
          {filtered.length === 0 ? (
            <div className="quick-open-empty">{sources.length === 0 ? "No documents in your library yet." : "No matching documents."}</div>
          ) : filtered.map(({ source, paths }, index) => (
            <button
              key={source.id}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className={`quick-open-item ${index === activeIndex ? "active" : ""}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => open(source)}
            >
              <span className="quick-open-item-title">
                {paths.length > 0 && (
                  <span className="quick-open-group-path">{paths[0]} › </span>
                )}
                {attachmentDisplayTitle(source)}
              </span>
              <span className="quick-open-item-meta">
                {paths.length > 1 && <span title={paths.join("\n")}>{paths.length} groups</span>}
                <span>{documentTypeLabel(source)}</span>
                <span>{compactProgress(source)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
