# Dace architecture

This document records the current view map and the parts of the SQLite data
model used by the reading and note-taking flows. The Rust backend is the source
of truth for persisted state; React calls it through named API modules.

## Views

```text
WorkspaceShell
  ├── WorkspaceRail and WorkspaceTopBar
  ├── Home
  ├── KnowledgeDesk
  │     ├── RecordListPanel
  │     │     └── DocumentsExplorer (shared document and note group tree)
  │     ├── RecordEditor
  │     └── KnowledgeContextPanel
  ├── LibraryView
  │     └── DocumentsExplorer (same tree, full-size columns)
  ├── ResearchReaderView
  │     └── ReaderDrawer (including document Info and tags)
  ├── KnowledgeGraphView
  ├── SettingsView
  └── TerminalView
```

Cross-view actions travel through intents in `src/core/appIntents.ts`. The
save registry in `src/core/saveRegistry.ts` coordinates pending writes before
the app closes.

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
- `reading_state` stores the Reader position; `app_settings` stores backed-up
  application settings.

`.dacebackup` contains a consistent SQLite snapshot and verified managed
document files. Restore validates the archive in a staging area and then
upgrades older database schemas on startup. Legacy `.ndarchive` restore remains
supported.

## Frontend and backend boundary

Frontend persistence wrappers live in `src/knowledge/knowledgeApi.ts`,
`src/attachments/attachmentsApi.ts`, `src/attachments/collectionsApi.ts`, and
other named `*Api.ts` modules. Rust commands validate inputs and return
`Result<T, String>`. Managed file paths are resolved through
`AttachmentStorage::resolve_path`.
