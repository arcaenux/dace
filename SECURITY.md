# Security Policy

## Supported versions

Dace is pre-release (`0.2.x`). Security fixes go into the latest release and
the `main` branch only.

| Version | Supported |
|---------|-----------|
| Latest `0.2.x` release and `main` | ✅ |
| Older releases and commits | ❌ |

Installed copies receive fixes through the built-in updater
(**Settings → About → Check for updates**).

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through GitHub: open the repository's **Security** tab
and choose **Report a vulnerability**. Please include:

- what the problem is and where it is
- steps to reproduce it
- the impact you expect
- a suggested fix, if you have one

You should get an acknowledgement within 72 hours and a status update within
7 days.

## How Dace handles your data

Font role choices are stored with app settings. The Settings picker also stores
up to eight recently selected font names in local storage for convenience.
Desktop font enumeration reads installed font metadata locally; it does not
download fonts or make network requests. Font family names are sanitized before
they are used in CSS.

- **Local storage.** Notes, note kinds, source document links, wiki links,
  note and document tags, groups, highlights, relationships, document
  titles/authors, note aliases, link suggestions and their dismissed/accepted
  states, reading positions and per-document PDF page view preferences are kept in a
  SQLite database in Dace's data folder
  (`%APPDATA%\com.dace.app` on Windows,
  `~/.local/share/com.dace.app` on Linux). Imported documents are kept there
  too, or in the vault folder you choose.
- **Search index.** Extracted document text is stored in the same local
  database to support offline search. It is derived from imported documents,
  excluded from `.dacebackup` files, and rebuilt in the background after a
  restore. It is never sent over the network.
- **No account, no telemetry.** Dace does not send your notes, documents or
  usage data anywhere.
- **Local link suggestions.** Titles, aliases and note text are compared in
  the local database after saves. Reader idea matches use the locally rendered
  PDF text layer. This adds no network requests; suggestions are stored in the
  database and included in ordinary backups.
- **Daily review.** Highlight references, card IDs and scheduling dates are
  stored locally in `review_items`; question and answer text stays in the
  existing note or highlight. Review adds no network requests, and its table is
  included in local backups.
- **Meaning search (opt-in).** After you explicitly confirm the download, Dace
  obtains `Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx` from Hugging Face.
  The quantized ONNX model is Apache-2.0 licensed, 22,972,370 bytes, and checked
  against SHA-256 `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`.
  Notes and highlights are embedded locally and are never sent to Hugging Face
  or another service. Embeddings are rebuildable and excluded from backups.
  Turning the feature off removes the model cache and vector data.
- **Backups are not encrypted.** A `.dacebackup` file contains your whole
  library in readable form; keep it somewhere you trust.

## Attack surface

- **Network**
  - *Updates:* Dace checks GitHub Releases for new versions. Every update is
    signed, and the updater rejects any package whose signature does not
    match the public key built into the app.
  - *Side browser extra:* when enabled, sites you choose (ChatGPT, Gemini, …) load in a separate
    browser view. Remote pages get no access to Dace's commands, so they
    cannot read your notes or files. The view shares the app's browser
    profile, so sign-ins persist.
- **Documents.** PDFs are rendered by `pdfjs-dist`, and text and Markdown
  files are shown as plain text. Document bytes are read only through managed
  attachment paths, with size limits (up to 500 MB for PDF/raw reading), and a
  Content-Security-Policy limits what the app's own pages can load.
- **Database.** SQLite parses the library database and, during restore, the
  database inside a backup. Restores are validated (SHA-256 fingerprints,
  size limits, path checks) before anything is replaced, and a recovery
  snapshot of the current library is kept.
- **File system.** Dace reads only the files you choose to import and writes
  only to its data folder, your vault folder and the backup locations you
  pick.
- **Optional extras.** Terminal, Side browser and Speed Read are off by
  default and their interface code loads only while enabled. The Terminal
  extra runs a shell you start yourself; Dace never runs commands on its own.
- **App commands.** The frontend can only call commands that are registered
  explicitly in the Rust backend.

## Out of scope

- Attacks that need physical access to an unlocked computer
- Problems in dependencies that have no upstream fix yet
- The security of third-party sites opened in the side browser
- Social engineering
