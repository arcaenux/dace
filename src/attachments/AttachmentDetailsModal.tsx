import { FC, FormEvent, useState, useEffect, useRef } from "react";
import { attachmentDisplayTitle, AttachmentDetails, formatFileSize } from "./types";
import * as api from "./attachmentsApi";
import { useDismissable } from "../core/useDismissable";
import type { ShowNotice } from "../core/notices";

interface AttachmentDetailsModalProps {
  attachmentId: string;
  onClose: () => void;
  onShowNotice: ShowNotice;
  onUpdated?: () => void;
}

export const AttachmentDetailsModal: FC<AttachmentDetailsModalProps> = ({
  attachmentId,
  onClose,
  onShowNotice,
  onUpdated,
}) => {
  const [details, setDetails] = useState<AttachmentDetails | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [copiedHash, setCopiedHash] = useState<boolean>(false);
  const [metadataTitle, setMetadataTitle] = useState("");
  const [metadataAuthor, setMetadataAuthor] = useState("");
  const [isSavingMetadata, setIsSavingMetadata] = useState(false);
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);

  useDismissable(true, onClose, modalRef, {
    group: "attachment-dialog",
    autoFocus: true,
    restoreFocus: true,
  });

  useEffect(() => {
    setMetadataTitle(details ? attachmentDisplayTitle(details) : "");
    setMetadataAuthor(details?.author || "");
    setMetadataError(null);
  }, [details?.id, details?.title, details?.author]);

  const handleMetadataSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!details || isSavingMetadata) return;
    const title = metadataTitle.trim();
    const author = metadataAuthor.trim();
    if ([...title].length > 300) {
      setMetadataError("Title must be 300 characters or fewer");
      return;
    }
    if ([...author].length > 300) {
      setMetadataError("Author must be 300 characters or fewer");
      return;
    }
    setIsSavingMetadata(true);
    setMetadataError(null);
    try {
      const updated = await api.updateAttachmentMetadata(details.id, title, author || null);
      setDetails(updated);
      onUpdated?.();
      onShowNotice("Document title and author saved");
    } catch (error) {
      setMetadataError(
        error instanceof Error && error.message
          ? error.message
          : "Could not save document details"
      );
    } finally {
      setIsSavingMetadata(false);
    }
  };

  useEffect(() => {
    let isMounted = true;
    async function load() {
      setIsLoading(true);
      try {
        const res = await api.getAttachmentDetails(attachmentId);
        if (isMounted) setDetails(res);
      } catch (err) {
        console.error("Failed to load attachment details:", err);
        onShowNotice("Failed to load attachment metadata");
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }
    load();
    return () => {
      isMounted = false;
    };
  }, [attachmentId, onShowNotice]);

  const copyHashToClipboard = () => {
    if (details?.sha256_hash) {
      navigator.clipboard.writeText(details.sha256_hash);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 2000);
      onShowNotice("SHA-256 hash copied to clipboard");
    }
  };

  return (
    <div
      className="overlay-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Attachment Details"
    >
      <div ref={modalRef} className="attachment-details-modal">
        <div className="details-header">
          <h3 className="details-title">Document Storage & Integrity</h3>
          <button type="button" className="card-close-btn" onClick={onClose}>
            ×
          </button>
        </div>

        {isLoading ? (
          <div className="details-loading">Verifying cryptographic hash on disk...</div>
        ) : details ? (
          <div className="details-body">
            <div className="details-field">
              <span className="details-label">Title</span>
              <span className="details-value-strong">{attachmentDisplayTitle(details)}</span>
            </div>

            <div className="details-field">
              <span className="details-label">Author</span>
              <span className="details-value">{details.author?.trim() || "Not specified"}</span>
            </div>

            <form className="details-metadata-form" onSubmit={handleMetadataSubmit}>
              <div className="details-metadata-field">
                <label htmlFor="details-metadata-title">Edit title</label>
                <input
                  id="details-metadata-title"
                  type="text"
                  value={metadataTitle}
                  onChange={(event) => setMetadataTitle(event.target.value)}
                  maxLength={300}
                  placeholder="Leave blank to use the filename"
                  disabled={isSavingMetadata}
                />
              </div>
              <div className="details-metadata-field">
                <label htmlFor="details-metadata-author">Edit author</label>
                <input
                  id="details-metadata-author"
                  type="text"
                  value={metadataAuthor}
                  onChange={(event) => setMetadataAuthor(event.target.value)}
                  maxLength={300}
                  placeholder="Author or creator"
                  disabled={isSavingMetadata}
                />
              </div>
              {metadataError && (
                <p className="details-metadata-error" role="alert">
                  {metadataError}
                </p>
              )}
              <button
                type="submit"
                className="desk-btn"
                disabled={isSavingMetadata}
              >
                {isSavingMetadata ? "Saving…" : "Save details"}
              </button>
            </form>

            <div className="details-field">
              <span className="details-label">Original Filename</span>
              <span className="details-value-strong">{details.file_name}</span>
            </div>

            <div className="details-field">
              <span className="details-label">Integrity Status</span>
              <div className="integrity-status-pill">
                {!details.file_exists ? (
                  <span className="status-badge error">⚠ File missing from disk</span>
                ) : details.integrity_ok ? (
                  <span className="status-badge success">✓ SHA-256 Verified Intact</span>
                ) : (
                  <span className="status-badge warning">⚠ Checksum Mismatch (Corrupted)</span>
                )}
              </div>
            </div>

            {details.search_text_status === "no-text" && (
              <div className="details-field">
                <span className="details-label">Search</span>
                <span className="details-value">No searchable text</span>
              </div>
            )}
            {details.search_text_status === "error" && (
              <div className="details-field">
                <span className="details-label">Search</span>
                <span className="details-value">Text could not be indexed</span>
              </div>
            )}

            <div className="details-field">
              <span className="details-label">Cryptographic Checksum (SHA-256)</span>
              <div className="hash-row">
                <code className="details-hash-code">{details.sha256_hash}</code>
                <button
                  type="button"
                  className="hash-copy-btn"
                  onClick={copyHashToClipboard}
                  title="Copy SHA-256 Hash"
                >
                  {copiedHash ? "Copied" : "Copy"}
                </button>
              </div>
            </div>

            <div className="details-field">
              <span className="details-label">Relative Managed Storage Path</span>
              <code className="details-storage-path">{details.storage_path}</code>
            </div>

            <div className="details-grid-row">
              <div className="details-field">
                <span className="details-label">File Size</span>
                <span className="details-value">
                  {formatFileSize(details.file_size)} ({details.file_size.toLocaleString()} bytes)
                </span>
              </div>

              <div className="details-field">
                <span className="details-label">MIME Type</span>
                <span className="details-value">{details.mime_type}</span>
              </div>
            </div>

            <div className="details-grid-row">
              <div className="details-field">
                <span className="details-label">Import Timestamp</span>
                <span className="details-value">
                  {new Date(details.created_at).toLocaleString()}
                </span>
              </div>

              <div className="details-field">
                <span className="details-label">Referencing Notes</span>
                <span className="details-value">
                  {details.associated_records.length} {details.associated_records.length === 1 ? "note" : "notes"}
                </span>
              </div>
            </div>

            <div className="details-footer">
              <button
                type="button"
                className="desk-btn secondary"
                onClick={() => api.openAttachmentInSystem(details.id)}
              >
                Open in System ↗
              </button>
              <button type="button" className="desk-btn primary" onClick={onClose}>
                Dismiss
              </button>
            </div>
          </div>
        ) : (
          <div className="details-error">Attachment information not found.</div>
        )}
      </div>
    </div>
  );
};
