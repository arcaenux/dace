# Stage 6 — Automatic link suggestions

## 1. What changed

- Notes can have up to 30 alternate names. Dace suggests title and alias mentions, plus notes that share a document, group or highlight.
- Related suggestions show a reason. Accepting creates a typed note connection; dismissing stays dismissed, including when the other note is refreshed.
- Connections can show or hide suggestions as dashed lines. Settings provide Off, Suggest (default) and Auto-link exact titles.
- The Reader can underline note titles and aliases in PDF pages, show a note preview on hover and open that note in its side pane.
- Link suggestions and their decisions travel with normal database backups.

## 2. Files changed or added

- Rust and database: `src-tauri/src/db.rs`, `src-tauri/src/knowledge/commands.rs`, `src-tauri/src/knowledge/models.rs`, `src-tauri/src/knowledge/repository.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/settings/mod.rs`, `src-tauri/src/reader/repository.rs`, `src-tauri/src/reader/tests.rs`, `src-tauri/src/vault.rs`, `src-tauri/src/backup/tests.rs`.
- Notes UI and API: `src/knowledge/KnowledgeContextPanel.tsx`, `src/knowledge/KnowledgeDesk.tsx`, `src/knowledge/RecordRelationshipsPanel.tsx`, `src/knowledge/knowledgeApi.ts`, `src/knowledge/types.ts`.
- Reader, graph and settings: `src/reader/knownIdeas.ts` (new), `src/reader/PdfViewer.tsx`, `src/reader/ContinuousPdfViewer.tsx`, `src/reader/ResearchReaderView.tsx`, `src/reader/ReaderDrawer.tsx`, `src/graph/KnowledgeGraphView.tsx`, `src/graph/graphSimulation.ts`, `src/settings/SettingsView.tsx`, `src/settings/settingsSchema.ts`, `src/settings/types.ts`.
- Styles and frontend tests: `src/styles/graph.css`, `src/styles/knowledge-desk.css`, `src/styles/reader.css`, `tests/knownIdeas.test.ts` (new), `tests/settingsSystem.test.ts`, `package.json`.
- Project docs: `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/PLAN.md`, `docs/ARCHITECTURE.md`, and this report.

## 3. Migration

Migration 13 adds `records.aliases` with an empty JSON-array default, the `link_suggestions` table with state/layer/score constraints and record foreign keys, and an index for target and state lookups. It runs in one transaction and records version 13.

The migration test builds a realistic version 5 database, upgrades it step by step through version 13, checks that original notes, tags, links, documents, highlights, comments, groups and Reader-note tags remain, then runs the migration again and checks the dismissed suggestion and migration history are unchanged. A backup snapshot and archive test checks that a dismissed suggestion survives export. Existing restore tests cover upgrading a version 5 backup and legacy `.ndarchive` restore.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — passed, 190 tests.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed. Vite reported a large-bundle advisory and a mixed static/dynamic import advisory for the Tauri event module.
- `cargo test --manifest-path src-tauri/Cargo.toml` — passed, 96 tests.
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed with 25 warnings; main baseline was 25.
- `git diff --check` — passed.

## 5. Desktop checks

1. Open **Settings → Knowledge links**. Confirm **Suggest** is selected, turn Reader ideas on, and save.
2. Create a note titled **Deadlock**. Create another note whose text says “this causes a deadlock”. Open its **Related** panel and confirm **Deadlock** appears with “mentions Deadlock”.
3. Choose **Builds on** and accept. Confirm the connection appears under the note's connections and as a solid line in **Connections**.
4. Create another note mentioning **Deadlock**, dismiss its suggestion, then open or edit either note. Confirm the dismissed pair does not return.
5. Add an alias to a note in **Info**. Open a PDF containing that alias or note title. Confirm the match is underlined; hover to see the note preview, then click to open it beside the PDF.
6. In **Connections**, toggle **Suggested links** off and on. Confirm suggested dashed lines disappear and return while accepted connections remain.
7. Try **Off**, **Suggest** and **Auto-link exact titles** in Settings. In Auto-link mode, save a note with an exact note title in its prose and confirm the connection is created; aliases alone should remain suggestions.
8. Export a `.dacebackup` from **Settings → Backup & recovery**. The automated backup test verifies dismissal preservation; do not restore over a library that contains notes you need.

## 6. Unverified items and limitations

- I did not launch the desktop app or visually inspect light/dark appearance or window sizes; the maintainer's real library stays untouched. Please run the desktop steps above by hand.
- Reader underlines are implemented in PDF text layers. Scanned pages have no selectable text and therefore cannot show matches.
- The production build succeeds with the two Vite advisories listed above. No dependency was added and no network calls were introduced.

## 7. Branch, commits and push

- Branch: `feat/stage-6-auto-linking` (based on main containing Stage 5b).
- Commits:
  - `351577a` — `feat(knowledge): suggest links between notes`
  - `bdae3a6` — `feat(reader): show known ideas and link suggestions`
  - `17f1ba4` — `docs: describe Stage 6 note links`
- `518327b` — `docs: record Stage 6 report`
- The final report update is committed as `docs: record Stage 6 push status`.
- Push status: pushed to `origin/feat/stage-6-auto-linking`, including this report update.
