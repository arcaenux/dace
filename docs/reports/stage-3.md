# Stage 3 — Tags and note groups

## 1. What changed

- Documents can be tagged in Reader Info or from the documents right-click menu. Tags appear on document rows, are included in search, and filter the documents panel and Library.
- Notes use the same nested groups as documents. The Knowledge Desk reuses `DocumentsExplorer`; notes can be multi-selected, dragged into groups, or added and removed through the right-click menu. New notes join the selected group, and deleting a note clears its group membership.
- Opening a mixed group shows its documents and notes under separate labels.
- Added migration 9 and backup coverage for document tags and note group membership.
- Fixed the three Stage 2b collapsible-if clippy warnings.

## 2. Files changed or added

- `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/PLAN.md`
- `docs/ARCHITECTURE.md`, `docs/reports/stage-3.md`
- `src-tauri/src/db.rs`
- `src-tauri/src/attachments/collections.rs`, `commands.rs`, `models.rs`, `repository.rs`
- `src-tauri/src/backup/restore.rs`, `restore_tests.rs`
- `src-tauri/src/knowledge/repository.rs`, `src-tauri/src/lib.rs`
- `src/attachments/attachmentsApi.ts`, `collectionTypes.ts`, `collectionsApi.ts`, `types.ts`
- `src/documents/DocumentDialogs.tsx`, `DocumentsExplorer.tsx`, `documentTree.ts`, `useDocumentDrag.ts`
- `src/knowledge/KnowledgeDesk.tsx`, `RecordListPanel.tsx`
- `src/reader/ReaderDrawer.tsx`, `src/styles/documents.css`, `tests/librarySystem.test.ts`

## 3. Migrations and backup tests

- Migration **9** adds `attachment_tags(attachment_id, tag_id, created_at)`, keyed by both IDs, with cascading foreign keys to `attachments` and the shared `tags` table, plus an index on `tag_id`.
- The migration test starts with version 5 data, applies versions 6, 7, 8 and 9 step by step, checks existing notes, tags, links, documents, highlights, comments, settings and group memberships, reruns migration 9, and confirms document deletion cascades its tag rows.
- Backup restore tests round-trip document tags and note group membership. Existing version 5 backup upgrade and legacy `.ndarchive` restore tests also pass.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — 167 passed, 0 failed.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed. Vite reported the existing large bundle and dynamic import warnings.
- `cargo test --manifest-path src-tauri/Cargo.toml` — 88 passed, 0 failed.
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed with 25 warnings.
- Clippy baseline: local `main` had 25 warnings before Stage 3 checks; the Stage 2b branch had 28 before the three requested fixes. Stage 3 ends at 25. The local `main` is ten commits behind `origin/main`.
- `git diff --check` — passed. Rust files changed for the stage were formatted with `rustfmt --edition 2024`.

## 5. What to test by hand in the desktop app

1. Open the Library and import three documents you can recognize. Right-click each one, choose **Add tag**, and enter `exam`.
2. Filter the documents panel or Library by `exam`. Confirm that only those three documents appear, and that each row shows an `exam` chip. Search for `exam` and confirm the same documents match.
3. Open one document in Reader, open its **Info** tab, and remove the `exam` tag. Confirm the chip disappears from the Library after it refreshes.
4. Open the Knowledge Desk and its left library panel. Create a group, then Ctrl-click two notes and drag them onto that group. Add two documents to the same group from the Library or documents panel.
5. Open the group in the Knowledge Desk. Confirm it shows the documents and notes in separate labelled sections. Right-click a note to remove it from the group, then add it back.
6. Select the group and create a new note. Confirm the note appears in that group's Notes section. Delete a grouped note and confirm it disappears from the group.
7. Close and reopen Dace. Confirm the document tags and the remaining group contents are still present.

## 6. Unsure, skipped, risky, or not verified

- The Stage 2b prerequisite was not met in this checkout: Stage 2b is not an ancestor of local `main`, and local `main` is behind `origin/main` by ten commits. After the user asked to continue, this branch was created from `feat/stage-2b-documents-panel` so its code was available. The Stage 3 branch therefore does not satisfy the requested clean, up-to-date `main` base.
- I did not launch the desktop app or visually inspect light/dark mode and the 960×600–2560×1440 range. The numbered desktop checks above remain for the maintainer.
- No new dependencies, network calls, or deletion of unrelated user data were introduced. Document tag associations cascade when their document is deleted, and note group memberships are removed when their note is deleted. App identifiers, internal IDs, Tauri command names, settings keys, vault layout, and release configuration are unchanged.

## 7. Branch, commits, and push

- Branch: `feat/stage-3-tags-and-note-groups`.
- Commits: `feat(library): add document tags and note groups` is pending final Git steps; the report will get a follow-up docs commit after push status is known.
- Pushed: no; pending the final Git step.
