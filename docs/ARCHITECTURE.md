# Dace architecture

This document records the current view map and the parts of the SQLite data
model used by the reading and note-taking flows. The Rust backend is the source
of truth for persisted state; React calls it through named API modules.

## Views

```text
WorkspaceShell
  ├── WorkspaceRail and WorkspaceTopBar
  ├── SearchEverythingDialog (Ctrl+Shift+F and the Ctrl+K search action)
  ├── Home
  ├── Notes (KnowledgeDesk; saved activity ID stays `knowledge-desk`)
  │     ├── RecordListPanel
  │     │     └── DocumentsExplorer (shared document and note group tree)
  │     ├── RecordEditor
  │     └── KnowledgeContextPanel (Outline, Links, Info)
  ├── LibraryView
  │     └── DocumentsExplorer (same tree, full-size columns)
  ├── ResearchReaderView
  │     └── ReaderDrawer (Notes, Highlights, Outline; document Info is a toolbar modal)
  ├── Connections (KnowledgeGraphView; saved activity ID stays `knowledge-graph`)
  ├── SettingsView
  └── Terminal extra (dynamic import when enabled; never a rail item)
```

The Notes context panel's Info view edits aliases and its Related view manages
suggestions.

Connections (`src/graph/`) is split into pure, tested layers: `graphModel`
(edge categories from `origin`, filters, islands, explicit paths, focus,
structure and timeline data), `graphLayout` (per-island stress or force layout,
label-aware overlap removal, island packing, reconciliation with saved
positions, mode layouts and camera fitting), `graphScene` (what is drawn and
emphasised in each mode) and `graphTheme` (line styles per category). The
canvas renderer and the React view sit on top. Positions are saved in
`app_settings` under `connections.positions.v1` (no migration); semantic
explanations come from `explain_semantic_link`, which reads stored vectors.
When a Reader known idea is opened, ReaderDrawer shows that note beside the PDF.

The Home view hosts the lazily loaded DailyReviewExtra when its setting is on.
The rail order is Home, Library, Reader, Notes, Connections and Settings.
Alt+1 through Alt+6 follow that order. The top bar opens Settings → Extras.
Side browser and Speed Read are also optional extras and load only when
enabled.

Meaning search is controlled by the `relatedByMeaning` setting. Settings starts
the user-confirmed model download; `semantic.rs` owns local embedding, semantic
search and the background index worker. Search Everything has a separate “by
meaning” option.

Cross-view actions travel through intents in `src/core/appIntents.ts`. The
save registry in `src/core/saveRegistry.ts` coordinates pending writes before
the app closes.

Typography preferences live in app settings: `appFont` (Interface), `textFont`
(Reading), `headingFont` (Headings) and `codeFont` (Code). The Settings picker
uses the local font enumeration command through `fontsApi.ts`; the recent-font
convenience list is held in local storage. CSS role tokens are defined in
`src/styles/tokens.css` and updated from `SettingsContext`.

The Knowledge Desk filters by note kind. `QuickCaptureDialog` is a shell
overlay opened by the global shortcut and appends to the Inbox without
changing the active view. `RichTextEditor` completes and opens `[[title]]`
links; `RecordEditor` shows incoming mentions.

## Stored data

`SCHEMA_VERSION` in `src-tauri/src/db.rs` is the highest supported database
version. Migrations are additive and recorded in `schema_migrations`.

- `records` stores notes. `tags` stores shared tag names. `record_tags` links
  tags to notes; `attachment_tags` links the same tags to documents.
- `attachments` stores document metadata and the managed relative storage
  path. The bytes live in managed attachment storage, outside SQLite.
- `collections` stores the nested group tree. `collection_items` stores
  membership with `item_type = 'source'` for documents or `item_type = 'note'`
  for notes. The tree is shared by the Library, documents panel and Knowledge
  Desk.
- `record_relationships`, `record_attachments`, `highlights`, `annotations`
  and `highlight_records` store connections between notes and documents.
- `records.kind` labels notes as `note`, `source_note`, `concept` or `inbox`;
  `records.source_id` links Reader notes to attachments while their legacy
  `reader-note:<id>` tags remain for compatibility. `note_links` stores parsed
  `[[title]]` links separately from typed `record_relationships`.
- `records.aliases` stores alternate note names as JSON text. `link_suggestions`
  stores pending, accepted and dismissed note pairs with their layer and reason.
  A background task recalculates suggestions after saves; user decisions survive
  recalculation and database backups.
- `reading_state` stores the Reader page, exact scroll offset, zoom, layout and
  per-document PDF view choice (`continuous_scroll`); `app_settings` stores
  backed-up application settings. Migration 12 adds the view choice, defaulting
  existing readers to continuous pages.
- `document_text` stores extracted page text for local full-text search. It is
  a derived index, excluded from backup snapshots, and rebuilt after restore.
- Migration 15 adds `semantic_chunks`, the sqlite-vec `semantic_vectors` virtual
  table, and `semantic_link_suggestions`. These derived rows are excluded from
  backup snapshots and rebuilt when meaning search is enabled after restore.
  Semantic rows surface through the existing Related API as layer 2 with reason
  “similar meaning”; migration 13's layer constraint is preserved.

Migration 13 adds aliases and `link_suggestions`. Knowledge settings choose Off,
Suggest or Auto-link exact title matches; a separate switch controls known-idea
underlines in the Reader. PDF page layers match local titles and aliases and
open the selected note in the Reader drawer.

`app_settings` also stores the `extras` switches in its existing JSON settings
object; this does not add a database migration. `lastActiveActivity` accepts
`terminal` so older installations that last used it can enable the Terminal
extra during conversion. The old `dace.assistant.open` browser key is read
when the new side-browser setting is absent.

`.dacebackup` contains a consistent SQLite snapshot and verified managed
document files. Restore validates the archive in a staging area and then
upgrades older database schemas on startup. Legacy `.ndarchive` restore remains
supported.

## Frontend and backend boundary

Frontend persistence wrappers live in `src/knowledge/knowledgeApi.ts`,
`src/attachments/attachmentsApi.ts`, `src/attachments/collectionsApi.ts`, and
other named `*Api.ts` modules. Document indexing and unified search wrappers
live under `src/documents/`. Rust commands validate inputs and return
`Result<T, String>`. Managed file paths are resolved through
`AttachmentStorage::resolve_path`.

PDF reading uses `PdfViewer` to select continuous or single-page presentation.
`ContinuousPdfViewer` measures page dimensions, keeps lightweight page slots
for the complete document and mounts canvas/text layers only near the viewport.
`pdfVirtualization.ts` owns page geometry, visible-range overscan and current
page selection. Reading position remains in `reading_state`; highlight anchors
stay page-relative so selection and navigation work in either presentation.

## Extras

`src/extras/<name>/manifest.ts` declares an extra's commands, note blocks,
views and settings. `src/extras/registry.ts` imports manifests only; individual
views use lazy `import()` calls after their setting is enabled. The built-ins
are documented in [EXTRAS.md](EXTRAS.md).

The Daily review extra is rendered on Home when enabled. `review_items` stores
SM-2 schedule state by `(item_type, item_id)`; highlight and concept content is
read from its source tables, while flashcards are parsed from note Markdown and
identified by note ID plus question hash. Recall mode is view state in Reader;
it blurs each PDF highlight overlay until that highlight is clicked.
