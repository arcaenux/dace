# Stage 4a report — Note kinds, wiki links and quick capture

## 1. What changed

- Added note kinds (`note`, `source_note`, `concept`, `inbox`) and attachment IDs for Reader source notes. Old `reader-note:<id>` tags remain in place and continue to be read.
- Added Markdown `[[title]]` suggestions, navigation, missing-note creation, incoming mention snippets, rename link updates and graph edges.
- Added note-kind filters and global `Ctrl+Shift+N` quick capture to one Inbox note.
- Added backup coverage for note metadata and note links.

## 2. Files changed or added

- **Backend and storage:** `src-tauri/src/db.rs`, `src-tauri/src/knowledge/models.rs`, `src-tauri/src/knowledge/repository.rs`, `src-tauri/src/knowledge/commands.rs`, `src-tauri/src/reader/repository.rs`, `src-tauri/src/backup/restore.rs`, `src-tauri/src/backup/restore_tests.rs`, `src-tauri/src/reader/tests.rs`, `src-tauri/src/vault.rs`, `src-tauri/src/lib.rs`.
- **Frontend:** `src/knowledge/KnowledgeDesk.tsx`, `src/knowledge/RecordEditor.tsx`, `src/knowledge/RecordListPanel.tsx`, `src/knowledge/knowledgeApi.ts`, `src/knowledge/types.ts`, `src/knowledge/wikiLinks.ts`, `src/knowledge/inboxCapture.ts`, `src/knowledge/QuickCaptureDialog.tsx`, `src/editor/RichTextEditor.tsx`, `src/reader/useReaderNote.ts`, `src/reader/readerApi.ts`, `src/graph/KnowledgeGraphView.tsx`, `src/graph/graphSimulation.ts`, `src/core/commandRegistry.ts`, `src/core/keyRules.ts`, `src/core/types.ts`, `src/core/useKeyboardShortcuts.ts`, `src/overlays/ShortcutReference.tsx`, `src/workspace/WorkspaceShell.tsx`.
- **Styles and tests:** `src/styles/documents.css`, `src/styles/knowledge-desk.css`, `src/styles/rich-editor.css`, `tests/noteModel.test.ts`, `package.json`.
- **Documentation:** `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/PLAN.md`, `docs/ARCHITECTURE.md`, `docs/reports/stage-4a.md`.

## 3. Migration

Migration **10** is additive and runs in one transaction. It adds `records.kind` (default `note`) and nullable `records.source_id` with `ON DELETE SET NULL`; backfills source-note metadata from existing `reader-note:<id>` tags without removing them; creates `note_links` with cascading note references, a self-link guard and lookup index; and enforces at most one Inbox record.

The Rust migration test upgrades a temporary database step by step from version 5 through 10. Its fixture includes notes, tags, typed links, documents, highlights, comments, group membership and a `reader-note:<id>` tag. It checks preserved rows and values after migration 10 and safely reruns migration 10. The backup restore test round-trips kind, source ID and a `note_links` row.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — passed, 169 tests.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed. Vite reported the existing large JavaScript chunk and an ineffective dynamic import warning; no build error.
- `cargo test --manifest-path src-tauri/Cargo.toml` — passed, 90 tests (including the Stage 4a migration, repository and backup tests).
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed, **25 warnings**, below the **28-warning** count measured on aligned local `main` before Stage 4a.

## 5. Manual desktop checks

1. Open a document that already has a Reader note. Confirm its note still opens beside the same document.
2. In the Knowledge Desk, check **All**, **Source notes**, **Concepts** and **Inbox** and confirm each list contains the expected notes.
3. Open a note, type `[[Dea`, choose **Deadlock**, save, and click the link. Confirm the linked note opens and its **Mentioned in** section shows the source sentence.
4. Type a link to a title that does not exist, click it, choose to create the note, and confirm the new note opens.
5. Rename a note with incoming wiki links. Confirm the prompt gives the count, accept it, and verify the links open the renamed note.
6. Open the Knowledge Graph and confirm wiki links appear more lightly than typed connections.
7. From the Reader, press `Ctrl+Shift+N`, enter a short line, and press Enter. Confirm Dace stays in the Reader and the line appears in the single Inbox note. Repeat with another line and check it appends.
8. Press `Ctrl+Shift+N` then Escape and confirm capture closes without changing the current view.
9. Repeat the visual checks in light and dark mode at the minimum window size and a wide window.

## 6. Unverified or risky

- The desktop app was not launched, and the manual steps above were not performed; this avoids opening the maintainer's real library. Check the visual behavior and acceptance flow by hand before merging.
- The production build emits a large-chunk advisory. This stage did not change chunking.
- Older backups and vault notes were not opened against real user data. Compatibility is covered by the temporary database migration and existing backup tests.

## 7. Branch, commits and push

- Branch: `feat/stage-4a-notes-model`.
- Base alignment: Stage 2b is merged in `origin/main`. Stage 3 is merged into local `main` and is an ancestor of this branch. The Stage 3 merge was not pushed to `origin/main`, consistent with the stage instruction to push only the stage branch.
- Commits: `9fb0086 feat(knowledge): add note kinds and wiki links storage`; `acdbdfa feat(knowledge-desk): add wiki links and quick capture`; `docs: record Stage 4a completion` (this report).
- Push status: this report is included in the Stage 4a branch push after all checks passed.
