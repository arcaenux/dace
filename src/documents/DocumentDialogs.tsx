import { FC, FormEvent, useRef, useState } from "react";
import { useDismissable } from "../core/useDismissable.ts";

interface GroupNameDialogProps {
  title: string;
  initialName?: string;
  submitLabel: string;
  inputLabel?: string;
  placeholder?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

/** Names a group. In-app, because `window.prompt` is missing on some platforms. */
export const GroupNameDialog: FC<GroupNameDialogProps> = ({
  title,
  initialName = "",
  submitLabel,
  inputLabel = "Group name",
  placeholder = "Novels",
  onSubmit,
  onCancel,
}) => {
  const [name, setName] = useState(initialName);
  const dialogRef = useRef<HTMLFormElement>(null);
  useDismissable(true, onCancel, dialogRef, { autoFocus: true, blocksShortcuts: true });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onSubmit(name.trim());
  };

  return (
    <div className="overlay-backdrop" role="dialog" aria-modal="true" aria-label={title}>
      <form ref={dialogRef} className="delete-confirm-dialog" onSubmit={submit}>
        <h3 className="confirm-title">{title}</h3>
        <input
          className="docs-name-input"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          onFocus={(event) => event.target.select()}
          placeholder={placeholder}
          aria-label={inputLabel}
          data-overlay-initial-focus=""
        />
        <div className="confirm-actions">
          <button type="button" className="desk-btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="desk-btn primary" disabled={!name.trim()}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
};

interface DeleteDocumentsDialogProps {
  title: string;
  count: number;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const DeleteDocumentsDialog: FC<DeleteDocumentsDialogProps> = ({
  title,
  count,
  busy,
  onConfirm,
  onCancel,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDismissable(true, onCancel, dialogRef, { autoFocus: true, blocksShortcuts: true });
  return (
    <div className="overlay-backdrop" role="dialog" aria-modal="true" aria-label="Delete from library">
      <div ref={dialogRef} className="delete-confirm-dialog">
        <h3 className="confirm-title">
          {count === 1 ? "Delete document?" : `Delete ${count} documents?`}
        </h3>
        <p className="confirm-message">
          {count === 1 ? `“${title}” and its highlights` : "These documents and their highlights"} will
          be permanently removed from Dace. This cannot be undone.
        </p>
        <div className="confirm-actions">
          <button type="button" className="desk-btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="desk-btn danger" disabled={busy} onClick={onConfirm}>
            {busy ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
};
