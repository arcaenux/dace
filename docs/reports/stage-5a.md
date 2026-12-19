# Stage 5a — Search everything

## 1. What changed

- Added migration 11 with a local, rebuildable `document_text` index. It uses
  SQLite FTS5 when available and LIKE search as a fallback.
- Added a background indexer for PDF pages, Markdown/text files and supported
  Word/PowerPoint files. It saves at most 20 pages per batch, resumes from
  saved pages after restart and shows progress in the documents panel.
- Added indexing status to document Info, including **No searchable text** for
  scanned PDFs and a readable error state when indexing fails.
- Added one keyboard-accessible search for document metadata, notes, highlight
  text/comments and text inside documents. Results are grouped and open the
  matching document page in Reader with a short-lived text mark.
- Document deletion removes its index rows. Backup snapshots omit derived
  document text; the normal startup indexer rebuilds it after restore.

## 2. Files changed or added

- Backend and storage: `src-tauri/src/db.rs`, `src-tauri/src/attachments/commands.rs`,
  `src-tauri/src/attachments/models.rs`, `src-tauri/src/attachments/repository.rs`,
  `src-tauri/src/attachments/tests.rs`, `src-tauri/src/search.rs`, `src-tauri/src/lib.rs`,
  `src-tauri/src/backup/service.rs`, `src-tauri/src/backup/tests.rs`.
- Frontend indexing and search: `src/documents/documentTextApi.ts`,
  `src/documents/documentTextIndexer.ts`, `src/documents/documentTextModel.ts`,
  `src/documents/searchModel.ts`, `src/documents/SearchEverythingDialog.tsx`,
  `src/documents/DocumentsPanel.tsx`, `src/workspace/WorkspaceShell.tsx`,
  `src/workspace/WorkspaceTopBar.tsx`, `src/core/commandRegistry.ts`,
  `src/core/types.ts`, `src/core/useKeyboardShortcuts.ts`,
  `src/overlays/CommandPalette.tsx`, `src/overlays/ShortcutReference.tsx`.
- Reader and styles: `src/reader/PdfViewer.tsx`,
  `src/reader/ResearchReaderView.tsx`, `src/styles/documents.css`,
  `src/styles/reader.css`.
- Attachment Info/API: `src/attachments/AttachmentDetailsModal.tsx`,
  `src/attachments/attachmentsApi.ts`, `src/attachments/types.ts`.
- Tests and docs: `tests/searchEverything.test.ts`,
  `tests/workflowIntegrity.test.ts`, `package.json`, `README.md`,
  `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/PLAN.md`,
  `docs/ARCHITECTURE.md`, `docs/reports/stage-5a.md`.

## 3. Migrations

- **Migration 11** creates the `document_text` FTS5 table. If FTS5 table
  creation is unavailable, it creates a normal indexed table used by LIKE
  search. The stepwise version-5 upgrade test checks representative existing
  notes, tags, links, attachments, highlights, comments and groups survive,
  verifies indexed page storage, and reruns migration logic to confirm it is
  idempotent.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — passed, 183 tests.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed. Vite reported bundle-size and existing dynamic
  import notices; it emitted the production bundle successfully.
- `cargo test --manifest-path src-tauri/Cargo.toml` — passed, 94 tests.
- After adding an explicit index-row deletion assertion, the focused attachment
  deletion test passed, 1 test.
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed with 25
  warnings, equal to the measured main baseline of 25.
- The Rust search performance test indexed 5,000 pages, found its unique match
  on page 4,387, and completed the measured search in under 200 ms.
- `git diff --check` — passed.

## 5. What to test by hand in the desktop app

1. Import a PDF with selectable text and a `.txt` or `.docx` document. Open
   the documents panel and confirm its indexing count advances and then stops.
2. Open each document's Info panel. Confirm indexed documents show searchable
   text as ready; use a scanned PDF and confirm it says **No searchable text**.
3. Press `Ctrl+Shift+F`, search for a word found only on a known PDF page, and
   confirm the Inside documents result shows its page and a marked excerpt.
4. Open that result. Confirm Reader goes to the matching page and marks the
   word briefly. Repeat with a word from a note, a highlight and a highlight
   comment; confirm each result opens the corresponding place.
5. Open `Ctrl+K` and choose **Search Everything**. Confirm it opens the same
   search, then use Up/Down and Enter to open a result and Escape to close it.
6. Close and reopen Dace while indexing is in progress; confirm indexing
   resumes. Export a backup and restore it, then confirm the index rebuilds.
7. Delete an indexed document and confirm it no longer appears in document
   text search.

## 6. Unsure, skipped or risky

- The desktop app was not launched, and no real Dace data or vault was opened.
  Visual appearance in light/dark mode and the requested 960×600 through
  2560×1440 window range still needs the manual desktop check above.
- PDF text extraction uses pdf.js and therefore holds the PDF bytes while it
  indexes that document; it processes pages and database writes in bounded
  batches and yields between batches.
- No dependencies, network calls, CSP changes, app identifiers or release
  settings were added or changed.

## 7. Branch, commits and push

- Branch: `feat/stage-5a-search-everything`.
- Commits:
  - `9e162bd feat(search): add rebuildable document text index`
  - `9129eb1 feat(search): add unified library search dialog`
  - `2b25905 docs: record Stage 5a search everything`
  - `0020dbe docs: confirm Stage 5a branch push`
  - `docs: record focused deletion verification` (this report update)
- Push: pushed to `origin/feat/stage-5a-search-everything`. No merge request or
  main-branch merge was made.
