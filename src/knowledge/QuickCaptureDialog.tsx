import { FC, FormEvent, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useDismissable } from "../core/useDismissable.ts";
import { appendInboxLine } from "./knowledgeApi.ts";

interface QuickCaptureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onShowNotice: (message: string) => void;
}

export const QuickCaptureDialog: FC<QuickCaptureDialogProps> = ({ isOpen, onClose, onShowNotice }) => {
  const [line, setLine] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const dialogRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useDismissable(isOpen, onClose, dialogRef, {
    group: "workspace-overlay",
    autoFocus: false,
    outsideClickGraceMs: 200,
  });

  useEffect(() => {
    if (!isOpen) return;
    setLine("");
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  if (!isOpen) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving || !line.trim()) return;
    setIsSaving(true);
    try {
      await appendInboxLine(line);
      onShowNotice("Added to Inbox");
      onClose();
    } catch (error) {
      onShowNotice(error instanceof Error ? error.message : "Could not add to Inbox");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="overlay-backdrop quick-capture-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Quick capture"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <form ref={dialogRef} className="quick-capture-dialog" onSubmit={submit}>
        <div className="quick-capture-heading">
          <div>
            <span>INBOX</span>
            <h2>Quick capture</h2>
          </div>
          <button type="button" className="kd-icon" onClick={onClose} aria-label="Close quick capture">
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <textarea
          ref={inputRef}
          value={line}
          onChange={(event) => setLine(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          aria-label="Capture a line for Inbox"
          placeholder="What do you want to remember?"
          rows={3}
        />
        <div className="quick-capture-footer">
          <span>Enter adds to Inbox. Esc closes.</span>
          <button type="submit" className="kd-text-btn is-primary" disabled={!line.trim() || isSaving}>
            {isSaving ? "Adding…" : "Add to Inbox"}
          </button>
        </div>
      </form>
    </div>
  );
};
