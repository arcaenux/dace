import { FC, useEffect, useState } from "react";
import {
  Info,
  Link2,
  ListTree,
  X,
  type LucideIcon,
} from "lucide-react";
import { KnowledgeRecord, MentionedInItem } from "./types";
import { RecordRelationshipsPanel } from "./RecordRelationshipsPanel";
import { RecordAttachmentsPanel } from "../attachments/RecordAttachmentsPanel";
import { RecordExcerptsSection } from "../reader/RecordExcerptsSection";
import { visibleNoteTags } from "../reader/noteSaveState.ts";
import type { ShowNotice } from "../core/notices.ts";

export interface DeskOutlineItem {
  level: number;
  text: string;
  line: number;
}

/** Derive a real outline from Markdown headings already present in the record. */
export function extractDeskOutline(content: string): DeskOutlineItem[] {
  const items: DeskOutlineItem[] = [];
  let inFence = false;

  content.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (inFence) return;

    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) return;

    const text = match[2].trim();
    if (!text) return;
    items.push({ level: match[1].length, text, line: index + 1 });
  });

  return items;
}

export type DeskPanelView = "links" | "outline" | "info";

export const DESK_PANEL_VIEWS: { id: DeskPanelView; label: string; icon: LucideIcon }[] = [
  { id: "outline", label: "Outline", icon: ListTree },
  { id: "links", label: "Links", icon: Link2 },
  { id: "info", label: "Info", icon: Info },
];

interface KnowledgeContextPanelProps {
  record: KnowledgeRecord;
  outline: DeskOutlineItem[];
  mentionedIn: MentionedInItem[];
  isFocusSpace: boolean;
  view: DeskPanelView | null;
  wordCount?: number;
  onNavigateToRecord: (targetId: string) => void;
  onShowNotice: ShowNotice;
  onOpenExcerptInReader?: (attachmentId: string, pageNumber: number) => void;
  onJumpToLine: (line: number) => void;
  onClose?: () => void;
  onSaveAliases?: (aliases: string[]) => Promise<void>;
}

const formatMetadataDate = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
};

export const KnowledgeContextPanel: FC<KnowledgeContextPanelProps> = ({
  record,
  outline,
  mentionedIn,
  isFocusSpace,
  view,
  wordCount,
  onNavigateToRecord,
  onShowNotice,
  onOpenExcerptInReader,
  onJumpToLine,
  onClose,
  onSaveAliases,
}) => {
  const [aliasText, setAliasText] = useState((record.aliases ?? []).join(", "));
  const [aliasesSaving, setAliasesSaving] = useState(false);
  useEffect(() => setAliasText((record.aliases ?? []).join(", ")), [record.id, record.aliases]);
  if (isFocusSpace) return null;
  const isOpen = view !== null;
  const meta = DESK_PANEL_VIEWS.find((item) => item.id === view);

  return (
    <aside
      className={`kd-panel ${isOpen ? "is-open" : ""}`}
      aria-label={meta ? meta.label : "Note context"}
      aria-hidden={!isOpen}
    >
      {isOpen && (
        <>
          <div className="kd-panel-head">
            <span className="kd-panel-title">{meta?.label}</span>
            {onClose && (
              <button
                type="button"
                className="kd-icon kd-icon-sm"
                onClick={onClose}
                aria-label="Close panel"
                title="Close panel"
              >
                <X size={13} strokeWidth={1.7} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="kd-panel-body">
            {view === "links" && (
              <>
                <section className="kd-mentioned-in" aria-label="Mentioned in">
                  <h3>Mentioned in</h3>
                  {mentionedIn.length === 0 ? (
                    <p className="kd-panel-empty">No notes mention this one yet.</p>
                  ) : (
                    <ul>
                      {mentionedIn.map((item) => (
                        <li key={`${item.link_kind}-${item.id}`}>
                          <button type="button" onClick={() => onNavigateToRecord(item.id)}>
                            <strong>{item.title}</strong>
                            <span>{item.sentence}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <RecordRelationshipsPanel
                  key={record.id}
                  recordId={record.id}
                  recordTitle={record.title}
                  refreshKey={record.updated_at}
                  onNavigateToRecord={onNavigateToRecord}
                  onShowNotice={onShowNotice}
                />
                <h3 className="kd-panel-section-title">This note's documents</h3>
                <RecordAttachmentsPanel
                  recordId={record.id}
                  onShowNotice={onShowNotice}
                  onOpenInReader={onOpenExcerptInReader}
                  compact
                />
                <RecordExcerptsSection
                  recordId={record.id}
                  onOpenExcerptInReader={onOpenExcerptInReader}
                  onShowNotice={onShowNotice}
                />
              </>
            )}

            {view === "info" && (
              <dl className="kd-info">
                <dt>Created</dt>
                <dd>{formatMetadataDate(record.created_at)}</dd>
                <dt>Updated</dt>
                <dd>{formatMetadataDate(record.updated_at)}</dd>
                {typeof wordCount === "number" && (
                  <>
                    <dt>Words</dt>
                    <dd data-count>{wordCount}</dd>
                  </>
                )}
                <dt>Tags</dt>
                <dd>{visibleNoteTags(record.tags).length > 0 ? visibleNoteTags(record.tags).map((tag) => `#${tag}`).join("  ") : "None"}</dd>
                <dt>Aliases</dt>
                <dd className="kd-alias-editor">
                  <textarea
                    value={aliasText}
                    onChange={(event) => setAliasText(event.target.value)}
                    aria-label="Note aliases"
                    placeholder="Add alternate names, separated by commas"
                    rows={3}
                  />
                  <button
                    type="button"
                    disabled={!onSaveAliases || aliasesSaving || aliasText === (record.aliases ?? []).join(", ")}
                    onClick={() => {
                      if (!onSaveAliases) return;
                      setAliasesSaving(true);
                      const aliases = aliasText.split(/[\n,]/).map((value) => value.trim()).filter(Boolean);
                      void onSaveAliases(aliases).catch(() => {}).finally(() => setAliasesSaving(false));
                    }}
                  >
                    {aliasesSaving ? "Savingâ€¦" : "Save aliases"}
                  </button>
                </dd>
              </dl>
            )}

            {view === "outline" && (
              <nav className="kd-outline" aria-label="Note outline">
                {outline.length === 0 ? (
                  <p className="kd-panel-empty">
                    Headings appear here. Start a line with <code>#</code>, or select a line and choose a heading.
                  </p>
                ) : (
                  <ol>
                    {outline.map((item, index) => (
                      <li key={`${item.line}-${index}`} data-level={Math.min(item.level, 4)}>
                        <button type="button" onClick={() => onJumpToLine(item.line)} title={item.text}>
                          {item.text}
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </nav>
            )}

          </div>
        </>
      )}
    </aside>
  );
};
