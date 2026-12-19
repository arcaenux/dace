# Dace Evolution Plan

This document records the working direction for Dace's staged evolution and
tracks the first stage, **Reading works reliably**. It is a product and
engineering plan, not a release announcement; version numbers and release
configuration stay in the existing release files.

---

## Part 2 — Reading works reliably

Reading is the core of Dace. Before adding more workspaces or breadth, the
existing reading loop has to be trustworthy at real document sizes and across
real sessions:

- **The window behaves like a desktop window.** Empty top-bar and toolbar areas
  drag the window, controls and fields opt out, and Focus Space does not turn
  the toolbar into an accidental drag target. Floating rail overlays close when
  dismissed or when a workspace is chosen.
- **Your place in a document survives.** Page, zoom, fit width, scroll position
  and layout are kept per document on disk, not only in memory or
  `localStorage`. Updates are debounced per attachment, ordered, retried after
  a load failure where safe, discarded when a document is permanently deleted,
  and flushed by the save registry before the window closes.
- **Large PDFs open.** PDF bytes are read through the backend's managed
  attachment storage and streamed as raw IPC bytes up to 500 MB, without a
  base64 data URL or a `dangerouslySetInnerHTML`/`innerHTML` path for user
  content. Missing or oversized files produce a readable error.
- **Documents have real details.** Attachments store a title and author. New
  Word and PowerPoint imports read title/creator from OOXML document properties
  when present and otherwise derive a readable title from the filename. Both
  fields can be edited in the Reader's Info tab and in attachment details, with
  validation, labels, keyboard access and clear errors. Existing documents get
  filename-derived titles during migration. The original filename stays
  visible.
- **Import fits the way people work.** The picker accepts several files, files
  can be dropped onto the Tauri window, and path import remains available.
  Notices summarize imported files, duplicates and failures and offer an
  **Open** action that selects the first imported document in the Reader.
  Browser fallbacks remain usable for development.

### Data and schema rules for Stage 1

- One additive schema migration, version 6, in a transaction and recorded in
  `schema_migrations`; `SCHEMA_VERSION` is 6 and the newer-database guard stays.
- Migration 6 adds `attachments.title`, `attachments.author` and
  `reading_state` (`attachment_id` key, `page`, `zoom`, `fit_width`,
  `scroll_top`, `layout`, `updated_at`) and backfills titles from existing
  filenames. Existing records, tags, relationships, attachments, links,
  highlights, annotations, settings and files are left unchanged.
- `.dacebackup` export/restore carries the new columns and reading state.
  Version 5 backups restore and then migrate, legacy `.ndarchive` backups still
  restore, and re-running migrations is safe.
- No app identifier, product name, bundle settings, updater config, release
  workflow, version number, legacy migration, internal ID, setting key,
  `localStorage` key, Tauri command name or vault layout is changed.
- New Rust commands validate their input. Managed file reads go through
  `AttachmentStorage::resolve_path` / `read_bytes`, and window/webview work is
  asynchronous. The side browser stays isolated from app commands.

---

## Part 4 — Verification and quality gates

Every stage is expected to keep the existing app intact while improving one
area end to end. For Stage 1 that means:

- **Behaviour tests, not source-string assertions for new controls.** New
  frontend suites exercise persistence/debounce/flush ordering, import and
  fallback paths, metadata validation and title fallback, and bytes/raw
  normalization. New tests are registered in the `package.json` `test` script.
- **Backend coverage.** Rust tests cover migration 6 on realistic version 5
  data, idempotent reopen, reading-state validation/persistence, title/author
  extraction and editing, raw byte reads for large files, backup round trips,
  version 5 restore-then-migrate, and legacy restore.
- **Safety.** Tests never touch a real Dace data folder or vault and never
  launch the desktop app. File-touching tests use fresh temporary directories
  and clean them up. Production code changes do not run on real user data
  during development.
- **Quality checks.** Run `npm ci`, `npm test`, `npx tsc --noEmit`,
  `npm run build`, `cargo test --manifest-path src-tauri/Cargo.toml` and
  `cargo clippy --manifest-path src-tauri/Cargo.toml`. The clippy warning count
  must not increase above the measured local-main baseline (25); format only changed Rust files
  with `rustfmt --edition 2024 <file>`.
- **Accessible, responsive UI.** New controls have labels/accessible names,
  keyboard support and visible focus. Text is at least 11px, light and dark
  themes work, and layouts are checked from 960×600 to 2560×1440.
- **Documentation travels with the change.** Update `CHANGELOG.md`,
  `README.md`, `CONTRIBUTING.md`, `SECURITY.md` and this plan. Keep commits in
  small Conventional Commits on the feature branch and push only that branch.

---

## Stage 1 checklist

- [x] Branch `feat/stage-1-reading-reliability` created from `main`
- [x] Top-bar and Reader toolbar drag regions with control opt-outs
- [x] Floating rail overlay closes on outside click, Escape/dismissal and
      workspace selection
- [x] Disk-persisted reading state (migration 6 `reading_state`)
- [x] Debounced per-attachment saves, ordered serialization, failure handling,
      discard on permanent delete and save-registry flush on close
- [x] PDF hydration applies saved page, zoom, fit width, scroll and layout,
      including scroll-only changes after cached render
- [x] Raw byte backend command with 500 MB limit and managed storage access
- [x] Title and author columns, OOXML extraction, editing UI and display-title
      fallback with original filename preserved
- [x] Multi-file picker, Tauri window drag-and-drop and path import
- [x] Post-import summary notices with **Open** action
- [x] Migration 6 test with realistic v5 data and safe rerun
- [x] Backup round-trip, v5 restore-then-migrate and legacy restore coverage
- [x] New frontend reliability suite registered in `package.json`
- [x] Rust tests, frontend tests, type-check and production build green
- [x] Clippy warnings at or below baseline
- [x] `CHANGELOG.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md` and
      `docs/PLAN.md` updated
- [x] Commits pushed to `feat/stage-1-reading-reliability` only
- [x] Stage 2b documents panel and groups merged into `origin/main`

## Stage 3 — Tags and note groups

Stage 3 was carried on `feat/stage-3-tags-and-note-groups`, created from the
Stage 2b branch. Stage 2b is now in `origin/main`; Stage 3 and its merge commit
are ancestors of Stage 4a's local `main` base. The Stage 3 branch remains on
origin for review.

- [x] Migration 9 adds document tags with cascading attachment deletion
- [x] Document tags can be managed in Reader Info and the document context menu
- [x] Document tags appear as chips and can be searched and filtered
- [x] Notes share document groups in the Knowledge Desk using the existing tree
- [x] Notes can be selected, dragged and added or removed from group menus
- [x] New notes join the selected group; deletion removes group membership
- [x] Backups cover document tags and note group membership
- [x] The three Stage 2b collapsible-if warnings are fixed
- [x] `npm ci`, `npm test`, TypeScript, production build, Rust tests and clippy
- [x] Documentation, architecture map and stage report
- [x] Stage branch commit created and pushed to origin
- [x] Stage 2b merge into `origin/main` is complete
- [x] Stage 3 merge into local `main` is complete

## Stage 4a - Note kinds, wiki links and quick capture

- [x] Migration 10 adds note kinds, source attachment IDs and `note_links`
- [x] Existing Reader notes are backfilled without removing their legacy tags
- [x] Source notes, excerpt concepts and note-kind filters are wired through
- [x] `[[title]]` completion, navigation, mention snippets and graph links
- [x] Rename flow counts and can update title-based wiki links
- [x] Global quick capture appends to a single Inbox without view navigation
- [x] Backup round-trip covers note kind, source ID and `note_links`
- [x] Stage 4a docs and report are complete
- [x] Stage 4a quality checks passed and branch pushed

Follow-up: stop writing `reader-note:<attachment id>` tags one release after
Stage 4a ships; keep reading them for older backups and note files.

## Stage 4b - A simpler app and optional extras

- [x] Stage 4a merge is in the base (`b160d15` on local `main`)
- [x] Reader side panel reduced to Notes, Highlights and Outline; document info
      moved to a toolbar menu and note links moved into the note
- [x] Notes side tools reduced to Outline, Links and Info; Connections opens
      with the current note centred
- [x] User-facing workspace names and rail order updated; stored IDs retained
- [x] Alt+number shortcuts and shortcut reference follow the rail order
- [x] Extras manifests declare commands, note blocks, views and settings
- [x] Terminal, Side browser and Speed Read are opt-in and lazy-loaded
- [x] Legacy Terminal, Side browser and saved Speed Read preferences are converted
- [x] Extras guide, app docs and architecture map updated
- [x] `npm ci`, `npm test` (172), TypeScript, production build, Rust tests (91)
      and Clippy (25 warnings; main baseline 25)
- [x] Stage report and final quality checks recorded
- [x] Stage branch committed and pushed

## Stage 4c - Configurable fonts

- [x] Preserve `appFont` and `textFont`; add heading and code font settings
- [x] Migrate older settings to EB Garamond headings and system monospace code
- [x] Route typography through four CSS role variables, including Reader headings
- [x] Replace font selects with searchable, filtered, virtualized native-font pickers
- [x] Add settings, picker model and stylesheet role checks
- [x] Stage report and quality checks recorded

## Stage 5a - Search everything

- [x] Migration 11 adds the rebuildable `document_text` index with LIKE fallback
- [x] Background indexing handles PDF pages and supported text/Office files,
      resumes in batches, and reports progress in the documents panel
- [x] Scanned PDFs and indexing failures are shown in document Info
- [x] Index rows are deleted with documents and excluded from backup snapshots
- [x] One keyboard-accessible search opens from Ctrl+Shift+F and Ctrl+K,
      groups documents, notes, highlights and inside-document matches
- [x] Document results open the Reader at the matching page with a brief mark
- [x] Run all Stage 5a checks and record outcomes in the stage report
- [x] Commit and push the finished stage branch

## Stage 5b - Continuous PDF scroll

- [x] Show PDF pages in a virtualized continuous column with stable page slots
- [x] Preserve page number, exact scroll offset and per-document page view
- [x] Keep PDF text selection, highlights, search jumps and Speed Read page-aware
- [x] Mark highlights in the scrollbar and track the page with most visible area
- [x] Add migration 12 for the continuous/single page preference
- [x] Add layout and virtualization model coverage for long documents
- [x] Record quality gates and manual desktop checks in the stage report
- [x] Commit and push the finished stage branch

## Stage 6 - Automatic link suggestions

- [x] Migration 13 adds note aliases and persisted link suggestions in one transaction
- [x] Suggest whole-word title and alias mentions outside code and existing links
- [x] Suggest notes sharing a document, group or highlight; preserve accepted and dismissed decisions
- [x] Show reasons beside notes, allow typed acceptance and dismissal, and draw toggleable dashed graph edges
- [x] Add Off, Suggest and Auto-link exact title settings; recalculate in background after saves
- [x] Add optional Reader underlines with note previews and side-pane opening
- [x] Keep link suggestions and dismissals in backups, with export coverage
- [x] Record quality checks and manual desktop steps in the stage report
- [x] Commit and push the finished stage branch

## Stage 7a - Daily review and recall

- [x] Migration 14 adds additive `review_items` schedule storage
- [x] Home review extra schedules highlights, concept notes and flashcards with SM-2
- [x] Important and Definition highlights enroll by setting; Remember this enrolls any highlight
- [x] `Question == Answer` cards keep Markdown unchanged and use note ID plus question hash
- [x] Reader Recall mode blurs PDF highlights until clicked
- [x] Backup snapshot test includes review schedule rows
- [x] Docs, architecture map and stage report updated
- [x] Run complete quality gates and record results in the stage report
- [x] Commit and push `feat/stage-7a-review`

## Stage 7b - Semantic links and meaning search

- [x] Migration 15 adds chunk metadata, sqlite-vec storage and semantic suggestions
- [x] Add the opt-in local model flow, SHA-256 verification and local indexing
- [x] Embed changed notes and highlights in background batches; pause while typing
- [x] Search notes and highlights by meaning and show semantic Related links
- [x] Exclude semantic rows from backups and rebuild the index after restore
- [x] Finish full stage quality checks and review warnings; report recorded
- [x] Commit and push `feat/stage-7b-semantic-links`
- Note: Migration 13 constrains `link_suggestions.layer` to `(1, 3)`. Migration
  15 stores semantic rows in `semantic_link_suggestions` and adapts them to
  layer 2 through the Related API, preserving the additive-only migration rule.
