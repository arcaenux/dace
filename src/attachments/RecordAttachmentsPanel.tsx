import {
  FC,
  useState,
  useEffect,
  useCallback,
  DragEvent as ReactDragEvent,
} from "react";
import {
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import {
  attachmentDisplayTitle,
  AttachmentSummary,
  formatFileSize,
  getViewerType,
  viewerTypeLabel,
} from "./types";
import * as api from "./attachmentsApi";
import { describeImportOutcome, importDroppedFiles, summarizeImportResults } from "./importFlow";
import { DocumentPreviewModal } from "./DocumentPreviewModal";
import { AttachmentDetailsModal } from "./AttachmentDetailsModal";
import type { ShowNotice } from "../core/notices";
import { discardReadingState } from "../reader/readingState";

interface RecordAttachmentsPanelProps {
  recordId: string;
  onShowNotice: ShowNotice;
  onOpenInReader?: (attachmentId: string, pageNumber: number) => void;
  /** Use the quiet, collapsible section treatment inside the Knowledge Desk rail. */
  compact?: boolean;
}

export const RecordAttachmentsPanel: FC<RecordAttachmentsPanelProps> = ({
  recordId,
  onShowNotice,
  onOpenInReader,
  compact = false,
}) => {
  const [attachments, setAttachments] = useState<AttachmentSummary[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);
  const [isExpanded, setIsExpanded] = useState<boolean>(true);

  // Modals state
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentSummary | null>(null);
  const [detailsAttachmentId, setDetailsAttachmentId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const loadAttachments = useCallback(async () => {
    setIsLoading(true);
    try {
      const list = await api.getRecordAttachments(recordId);
      setAttachments(list);
    } catch (err) {
      console.error("[RecordAttachmentsPanel] Error loading attachments:", err);
      onShowNotice("Failed to load attachments");
    } finally {
      setIsLoading(false);
    }
  }, [recordId, onShowNotice]);

  useEffect(() => {
    loadAttachments();
  }, [loadAttachments]);

  useEffect(() => {
    const onAttachmentDeleted = () => {
      void loadAttachments();
    };
    window.addEventListener("dace:attachment-deleted", onAttachmentDeleted);
    return () => window.removeEventListener("dace:attachment-deleted", onAttachmentDeleted);
  }, [loadAttachments]);

  const openImportedAttachment = (attachment: AttachmentSummary) => {
    if (onOpenInReader) {
      onOpenInReader(attachment.id, 1);
    } else {
      setPreviewAttachment(attachment);
    }
  };

  const showImportOutcome = (
    outcome: Awaited<ReturnType<typeof importDroppedFiles>>,
    fallbackMessage?: string
  ) => {
    const message = describeImportOutcome(outcome) || fallbackMessage;
    if (!message) return;
    const first = outcome.results[0]?.attachment;
    onShowNotice(
      message,
      7000,
      first
        ? { label: "Open", onClick: () => openImportedAttachment(first) }
        : undefined
    );
  };

  // Handle native file picker import (supports selecting several files)
  const handlePickAndImport = async () => {
    try {
      const results = await api.pickAndImportAttachments(recordId);
      const summary = summarizeImportResults(results);
      if (!summary?.first) return;
      await loadAttachments();
      onShowNotice(summary.message, 7000, {
        label: "Open",
        onClick: () => openImportedAttachment(summary.first!.attachment),
      });
    } catch (err: any) {
      console.error("[RecordAttachmentsPanel] Import error:", err);
      onShowNotice(`Import failed: ${err?.message || err}`);
    }
  };

  // Handle Drag & Drop file ingestion
  const handleDragOver = (e: ReactDragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e: ReactDragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  };

  const handleDrop = async (e: ReactDragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);

    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    const outcome = await importDroppedFiles(files, recordId);
    await loadAttachments();
    showImportOutcome(outcome);
  };

  // Disassociate from this note
  const handleDisassociate = async (attachmentId: string) => {
    try {
      const removed = await api.disassociateAttachmentFromRecord(recordId, attachmentId);
      if (!removed) {
        onShowNotice("Could not unlink document — the link may already be gone.");
      } else {
        onShowNotice("Document disassociated from note. (File remains in vault storage)");
      }
      await loadAttachments();
    } catch (err) {
      console.error("Failed to disassociate attachment:", err);
      onShowNotice("Failed to remove attachment link");
    }
  };

  // Permanently delete from storage
  const handlePermanentDelete = async (attachmentId: string) => {
    try {
      const deleted = await api.deleteAttachment(attachmentId);
      if (!deleted) {
        onShowNotice("Could not delete attachment file — it may already be gone.");
        setDeleteConfirmId(null);
        await loadAttachments();
        return;
      }
      discardReadingState(attachmentId);
      setDeleteConfirmId(null);
      if (previewAttachment?.id === attachmentId) setPreviewAttachment(null);
      if (detailsAttachmentId === attachmentId) setDetailsAttachmentId(null);
      onShowNotice("Managed document permanently purged from storage");
      window.dispatchEvent(new CustomEvent("dace:attachment-deleted", { detail: attachmentId }));
      await loadAttachments();
    } catch (err) {
      console.error("Failed to permanently delete attachment:", err);
      setDeleteConfirmId(null);
      await loadAttachments();
      onShowNotice("Failed to delete attachment file");
    }
  };

  return (
    <div
      className={`record-attachments-section ${isDraggingOver ? "drag-target-active" : ""}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="attachments-header">
        <button
          type="button"
          className={`attachments-title-wrap ${compact ? "desk-section-toggle" : ""}`}
          onClick={() => compact && setIsExpanded((current) => !current)}
          aria-expanded={compact ? isExpanded : undefined}
        >
          {compact &&
            (isExpanded ? (
              <ChevronDown size={13} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <ChevronRight size={13} strokeWidth={1.6} aria-hidden="true" />
            ))}
          <span className="attachments-heading">
            {compact ? "Documents" : "Managed Research Documents"}
          </span>
          <span className="attachments-counter">{attachments.length}</span>
        </button>

        <div className="attachments-actions">
          <button
            type="button"
            className={`desk-btn add-attachment-btn ${compact ? "quiet" : "primary"}`}
            onClick={handlePickAndImport}
            title="Import an external document into managed storage"
          >
            + Import Document
          </button>
        </div>
      </div>

      {(!compact || isExpanded) && (
        <>
          {/* Drag & Drop Overlay Callout */}
          {isDraggingOver && (
            <div className="drag-drop-banner">
              <span>Release to import document into managed storage</span>
            </div>
          )}

          {/* Attachments List */}
          <div className="attachments-list-container">
        {isLoading && attachments.length === 0 ? (
          <div className="attachments-loading-text">Loading documents...</div>
        ) : attachments.length === 0 ? (
          <div className="attachments-empty-state">
            <p className="empty-desc">Attach research materials, PDFs or notes.</p>
          </div>
        ) : (
          <div className="attachments-grid">
            {attachments.map((att) => {
              const type = getViewerType(att.mime_type, att.file_name);
              const displayTitle = attachmentDisplayTitle(att);
              const author = att.author?.trim();
              return (
                <div key={att.id} className="attachment-card">
                  <div className="attachment-card-top">
                    <span className={`file-type-pill type-${type}`}>
                      {viewerTypeLabel(type)}
                    </span>

                    {!att.file_exists && (
                      <span className="file-missing-badge" title="Physical file missing from storage directory">
                        Missing
                      </span>
                    )}

                    <div className="card-top-buttons">
                      <button
                        type="button"
                        className="icon-action-btn"
                        onClick={() => setDetailsAttachmentId(att.id)}
                        title="Inspect storage path, title & SHA-256 hash"
                        aria-label={`Inspect ${displayTitle}`}
                      >
                        ⓘ
                      </button>
                      <button
                        type="button"
                        className="icon-action-btn danger"
                        onClick={() => setDeleteConfirmId(att.id)}
                        title="Delete document from managed storage"
                        aria-label={`Delete ${displayTitle} from storage`}
                      >
                        ×
                      </button>
                    </div>
                  </div>

                  <div
                    className="attachment-filename"
                    onClick={() => setPreviewAttachment(att)}
                    title={`Preview ${displayTitle}`}
                  >
                    {displayTitle}
                  </div>
                  {author && <div className="attachment-author">{author}</div>}

                  <div className="attachment-meta-row">
                    <span className="file-size">{formatFileSize(att.file_size)}</span>
                    <span className="file-date">
                      {new Date(att.created_at).toLocaleDateString()}
                    </span>
                  </div>

                  <div className="attachment-card-actions">
                    {onOpenInReader && (
                      <button
                        type="button"
                        className="desk-btn primary"
                        onClick={() => onOpenInReader(att.id, 1)}
                        title="Read and annotate document in Research Reader"
                      >
                        Read
                      </button>
                    )}
                    <button
                      type="button"
                      className="desk-btn"
                      onClick={() => setPreviewAttachment(att)}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      className="desk-btn secondary"
                      onClick={() => api.openAttachmentInSystem(att.id)}
                      title="Open in system default application"
                    >
                      Open ↗
                    </button>
                  </div>

                  <div className="attachment-card-footer">
                    {deleteConfirmId === att.id ? (
                      <div className="delete-confirm-box">
                        <span className="confirm-warn-text">
                          Delete “{displayTitle}” from all notes? This removes the file and its
                          highlights from storage.
                        </span>
                        <div className="confirm-btns">
                          <button
                            type="button"
                            className="desk-btn danger-confirm"
                            onClick={() => handlePermanentDelete(att.id)}
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            className="desk-btn"
                            onClick={() => setDeleteConfirmId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="attachment-footer-links">
                        <button
                          type="button"
                          className="purge-file-link unlink-link"
                          onClick={() => handleDisassociate(att.id)}
                          title="Remove from this note only (keeps the file in storage)"
                        >
                          Unlink
                        </button>
                        <button
                          type="button"
                          className="purge-file-link"
                          onClick={() => setDeleteConfirmId(att.id)}
                          title="Permanently remove file from managed storage"
                        >
                          Delete from Storage
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          )}
          </div>
        </>
      )}

      {/* In-app Document Preview Modal */}
      {previewAttachment && (
        <DocumentPreviewModal
          attachment={previewAttachment}
          onClose={() => setPreviewAttachment(null)}
          onShowNotice={onShowNotice}
        />
      )}

      {/* Cryptographic Details & Integrity Modal */}
      {detailsAttachmentId && (
        <AttachmentDetailsModal
          attachmentId={detailsAttachmentId}
          onClose={() => setDetailsAttachmentId(null)}
          onShowNotice={onShowNotice}
          onUpdated={() => void loadAttachments()}
        />
      )}
    </div>
  );
};
