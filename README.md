# Dace

**A space for learning: reading, highlighting and writing.**

Dace is a desktop app for people who read deeply and write about what they
read. Import papers and documents, highlight passages, write notes beside the
source, link ideas together, and see which connections are still missing.

Your library lives on your own computer, in a SQLite database and a document
folder you can choose. There is no account, no subscription and no telemetry.

![The Notes workspace: a note list on the left and a note open for writing](docs/screenshots/notes.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/home.png" alt="Home: the clock, the note to continue, recent notes and Daily review"></td>
    <td width="50%"><img src="docs/screenshots/connections-tend.png" alt="Connections: islands of linked notes, named on the map, with the Tend list beside them"></td>
  </tr>
  <tr>
    <td><b>Home.</b> Pick up the last note, see what changed recently, and review what is due.</td>
    <td><b>Connections.</b> Linked notes form named islands. <b>Tend</b> lists the links worth making next.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/connections-focus.png" alt="Focus mode: one note, its typed links and the details panel"></td>
    <td><img src="docs/screenshots/notes-dark.png" alt="The Notes workspace in dark mode"></td>
  </tr>
  <tr>
    <td><b>Focus.</b> One note and its neighbours, with every link labelled by type.</td>
    <td><b>Dark mode.</b> The same calm layout, switched with <code>Ctrl+Shift+L</code>.</td>
  </tr>
</table>

<sub>Screenshots use a small made-up demo library.</sub>

---

## What you can do

| Area | What it does |
|------|--------------|
| **Home** | A clock and date, your most recent note to continue, recent notes, and quick ways into each workspace |
| **Notes** | Write and organise notes: a docked library with search, tag and note-kind filters, a clean writing page, and side tools for Outline, Links and Info. Link notes with `[[title]]`, review suggested connections, add aliases, see incoming mentions, and share the document groups tree |
| **Daily review** | Return to saved highlights, concept notes and `Question == Answer` flashcards from Home with spaced repetition. Recall mode blurs PDF highlights until you reveal each one. |
| **Library and documents panel** | See all your documents with status, progress, highlights and tags, and sort them into groups up to three levels deep. The same list opens beside any workspace (`Ctrl+Shift+E`). Search by title, author, file name, tag or group; filter by tag; select several and drag them onto a group; drop files on a group to import into it |
| **Reader** | Read PDFs (up to 500 MB), Word (`.docx`) and PowerPoint (`.pptx`) files, Markdown and text files; import several documents at once, including by dropping them on the window; scroll PDFs continuously or use single-page view; highlight passages by type; write a note beside the document; optionally underline known note titles and aliases. The Reader remembers your page, zoom, fit width, exact scroll position, page view and layout for each document |
| **Connections** | A map of your notes. Linked notes form separate islands, each named after its most linked note, and your arrangement is kept between visits. Five modes: **Atlas** (everything), **Focus** (one note and its neighbours), **Path** (how two notes connect through saved links), **Structure** (Part of, Example of, Builds on and Depends on as a hierarchy) and **Timeline**. **Tend** turns the map into a to-do list (see below) |
| **Extras** | Daily review is on by default; Terminal, Side browser, Speed Read and Related by meaning are opt-in. Extras load only while enabled. Meaning search downloads a ~23 MB local model only after confirmation |
| **Settings** | Appearance and fonts, startup, editor, Extras, knowledge link suggestions and Reader ideas, documents and storage (including the vault folder), backup and recovery, updates |

### Writing

- **Write normally.** Text is shown formatted, never as Markdown symbols.
- **Select text to format it.** A small toolbar appears over the selection:
  bold, italic, underline, strikethrough, highlight, code, link, headings,
  bulleted, numbered and check lists, quotes, and clear formatting.
- **Or type the symbols if you know them.** `# ` starts a heading, `- ` a
  list and `> ` a quote, while `**bold**`, `*italic*` and `==highlight==`
  turn into formatting as soon as they are closed.
- Notes are saved automatically and stored as Markdown.
- Type `[[` while writing to find another note and create a readable `[[Note title]]` link. Linked notes appear under **Mentioned in**, and **Connections** shows these links alongside typed connections.
- Use **All**, **Source notes**, **Concepts** or **Inbox** to filter the notes list. Reader notes keep their document link, and notes made from excerpts are concepts.
- Press `Ctrl+Shift+N` (or `Cmd+Shift+N` on macOS) from anywhere to add a line to **Inbox** without leaving the current workspace.
- In Search Everything, choose **by meaning** to find notes and highlights by local semantic similarity. In **Settings → Extras**, enable **Related by meaning** and confirm the ~23 MB model download first; note text is never uploaded.
- Reader tools are **Notes**, **Highlights** and **Outline**. Document details are in the toolbar menu; notes link back to other notes. Notes side tools show **Outline**, **Links** and **Info**, with a button to open **Connections** on the current note.
- Set note aliases in **Info**. The **Related** panel suggests whole-word title or alias mentions and notes sharing a document, group or highlight. Accept a suggestion and choose its connection type, or dismiss it. In **Settings → Knowledge links**, choose Off, Suggest or Auto-link exact titles, and turn Reader underlines on or off.
- Optional tools live in **Settings → Extras**. Terminal, Side browser and Speed Read start off and load only after you switch them on.

### Connections: a map that tells you what to do next

A picture of every note gets crowded fast. What helps is knowing which links
would add something new. **Tend** lists four kinds of them:

- **Missing bridges.** Suggested links that would join two separate islands,
  or two notes that are three or more steps apart. A link between ideas that
  are far apart is more likely to teach you something than one between notes
  that are already neighbours. Save or dismiss each one in place.
- **Not linked yet.** Notes outside every island, each with the best place it
  could go.
- **Keystone notes.** Single notes that alone hold parts of an island together.
  They are worth keeping clear and well linked.
- **Islands that may belong together.** Separate islands that keep being
  suggested to each other.

Each suggestion in a note's details says what it would add, for example
"Joins two separate groups" or "2 steps apart already". Everything is worked
out from your saved links and stored suggestion scores. Dace never invents a
connection, and suggestions are never used to build a path.

![Tend beside the Connections map in dark mode](docs/screenshots/connections-dark.png)

### Fonts

Dace ships no fonts of its own. **Settings → Appearance** has four font
settings, and each one changes only what its name says:

| Setting | Used for | Default |
|---------|----------|---------|
| Interface | Menus, buttons, lists and panels | System sans-serif |
| Notes and documents | The text you read and write | Same as Interface |
| Titles and headings | Page titles and headings inside notes | System serif |
| Code | Code blocks, shortcuts and the Terminal extra | System monospace |

The desktop app lists the fonts installed on your computer. A choice marked
**Same as** follows the setting it names, so one change carries through. A
sample below the settings shows where each font is used, and **Use default
fonts** resets all four.

![The four font settings with a live sample](docs/screenshots/settings-fonts.png)

### Your data

- **Vault folder.** In **Settings → Documents & storage** you can choose a
  folder (for example inside OneDrive or Dropbox). Imported documents are kept
  in `<vault>/Documents`, and every note is also written as a readable Markdown
  file in `<vault>/Notes`, kept up to date as you edit, rename and delete.
  Without a vault, documents stay in Dace's own data folder.
- **Your place and document details.** Each document keeps its reading
  position and layout on disk, and has a title and author you can edit. Word
  and PowerPoint files import their title and author on import; the original
  filename is always kept alongside them. Existing documents get a readable
  title from their filename when the library is upgraded.
- **Backups.** **Settings → Backup & recovery** exports your whole library
  (database, groups and documents) to a single `.dacebackup` file, checked with SHA-256
  fingerprints. Restoring validates the file first and keeps a recovery
  snapshot of your current library. Reading positions and document details
  travel with the library. Backups are not encrypted, so store them
  somewhere you trust. Older `.ndarchive` backups can still be restored.
- **Tags and groups.** Document tags share the library's tag list with notes.
  Tags, document group membership and note group membership are stored in the
  SQLite database and travel with `.dacebackup` exports.
- **Imported documents** are stored by content hash, so the same file is never
  stored twice and damaged files can be detected. You can import several files
  at once from the picker or by dropping them onto the window. A summary notice
  reports what was imported, skipped as a duplicate, or failed, and offers to
  open the first imported document.
- **Search everything.** Press `Ctrl+Shift+F`, or choose Search Everything
  from `Ctrl+K`, to search documents, notes, highlights and comments, and text
  inside supported documents. Document text is indexed locally in the
  background and the index is rebuilt after restoring a backup.
- **Meaning search.** After you opt in under Settings → Extras, Dace downloads
  a verified, quantized all-MiniLM-L6-v2 model into its app data folder. Search
  vectors are local, rebuildable and omitted from backups. A restore rebuilds
  them in the background. Turning the extra off deletes the model and vectors.

Dace's own data folder is `%APPDATA%\com.dace.app` on Windows and
`~/.local/share/com.dace.app` on Linux.

### Network use

Dace works offline. It only goes online to:

- check GitHub Releases for a signed update (shortly after launch, and from
  **Settings → About**), and
- load the sites you open in the side browser.
- download the quantized all-MiniLM-L6-v2 model from Hugging Face after you
  enable and confirm **Related by meaning**. Note and highlight text is embedded
  and searched locally; it is never uploaded.

---

## Platforms

| Platform | Status |
|----------|--------|
| Windows 10 / 11 | Primary platform: MSI and setup installers |
| Linux | Built in CI as `.deb`, `.rpm` and AppImage; less tested than Windows |
| macOS | Not built or tested yet |

---

## Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+K` | Command palette |
| `Ctrl+Shift+P` or `?` | Keyboard shortcut reference (`?` outside text fields) |
| `Ctrl+N` | New note |
| `Ctrl+S` | Save the open note now |
| `Ctrl+O` | Import a document |
| `Ctrl+P` | Open a document by name |
| `Ctrl+Shift+E` | Show or hide the documents panel |
| `Ctrl+Shift+F` | Search documents, notes, highlights and document text |
| `Ctrl+Shift+N` or `Cmd+Shift+N` | Quick capture a line to Inbox |
| `Ctrl+Shift+A` | Show or hide the Side browser (when enabled) |
| `Ctrl+Shift+L` | Switch light / dark mode |
| `Ctrl+Shift+R` | Speed Read (in the Reader, when enabled) |
| `Ctrl+B` | Hide or show the navigation rail (outside the writing area) |
| `Ctrl+B` / `Ctrl+I` / `Ctrl+U` | Bold / italic / underline (while writing) |
| `F11` | Focus Space |
| `Alt+1` … `Alt+6` | Home, Library, Reader, Notes, Connections, Settings |
| `Alt+Shift+1` … `Alt+Shift+3` | Reader layout: Read, Study, Write |
| `Esc` | Close the open overlay, or leave Focus Space |

Shortcuts don't reach Dace while you are typing inside the Side browser
(click anywhere in Dace first). In the Terminal, `Ctrl+K`, `Ctrl+B`, `Ctrl+N`,
`Ctrl+O`, `Ctrl+R` and `Ctrl+S` go to the shell when the Terminal extra is on. See
[docs/QUALITY-PASS.md](docs/QUALITY-PASS.md) for what has been tested on each
platform.

---

## Design

Dace aims to feel like a quiet desk, not a dashboard.

- **Calm surfaces.** Flat, solid surfaces with hairline borders and one
  accent colour. No glass, glow or decorative motion. Only menus and dialogs
  float above the page.
- **Readable type.** Text is never smaller than 11 px, and capital-letter labels
  keep their letter spacing small. Four font roles (above) cover the whole app.
- **Honest data.** Empty states say what is missing and how to add it.
  Suggestions are always shown as suggestions, and every explanation comes
  from stored data.
- **Keyboard first.** Every workspace has a shortcut, `Ctrl+K` reaches every
  command, and `Esc` closes whatever is open.
- **Light and dark.** Both modes use the same design tokens, defined in
  `src/styles/tokens.css`. `src/styles/quiet-ui.css` loads last and enforces the
  quiet rules, which the test suite checks.

---

## Development

### Prerequisites

| Tool | Version |
|------|---------|
| Node.js | 22.6 or newer (the test runner uses `--experimental-strip-types`) |
| Rust | stable, via [rustup](https://rustup.rs) |
| Windows | Microsoft Edge WebView2 (preinstalled on Windows 10 and 11) |
| Linux | `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`, `libgtk-3-dev` |

### Get started

```bash
git clone https://github.com/arcaenux/dace.git
cd dace
npm install
npm run tauri dev
```

`npm run tauri dev` starts the Vite dev server and the app window together.
Frontend changes reload instantly; Rust changes rebuild the app.

### Check your changes

```bash
npm test                                        # frontend tests (Node test runner)
cargo test --manifest-path src-tauri/Cargo.toml # backend tests
npx tsc --noEmit                                # type-check
```

### Build installers

```bash
npm run tauri build
```

Installers are written to `src-tauri/target/release/bundle/`. Official
releases are built by GitHub Actions; see [RELEASING.md](RELEASING.md).

---

## Tech stack

| Layer | Technology |
|-------|-----------|
| App framework | [Tauri 2](https://v2.tauri.app) |
| Frontend | React 19, TypeScript, Vite |
| Writing editor | [Tiptap 3](https://tiptap.dev) with Markdown storage |
| Backend | Rust (stable) |
| Database | SQLite via `rusqlite` (bundled), with full-text search when available |
| Documents | `pdfjs-dist` for PDFs; `zip` and `quick-xml` (Rust) read Word and PowerPoint files as text |
| Terminal | `portable-pty` and `xterm.js` |
| Updates | Tauri updater plugin, signed releases from GitHub |

---

## Project structure

```
dace/
├── src/                     React + TypeScript frontend
│   ├── workspace/           App shell, navigation rail, top bar, home screen
│   ├── knowledge/           Notes workspace, aliases, wiki links, suggestions and Inbox capture
│   ├── extras/              Optional tool manifests and dynamic views, including Daily review
│   ├── editor/              Rich-text writing editor (shared by Desk and Reader)
│   ├── library/             Library view and Quick Open
│   ├── documents/           Shared document and note group tree, search, dragging, import
│   ├── reader/              Reader: PDF and text viewers, known ideas, highlights and notes
│   ├── graph/               Connections: model, layout, insights (Tend), canvas renderer
│   ├── assistant/           Side browser service API
│   ├── attachments/         Document storage API and previews
│   ├── backup/              Backup and restore dialogs
│   ├── settings/            Settings view, vault, updates, fonts
│   ├── terminal/            Terminal session API
│   ├── overlays/            Command palette, shortcut reference
│   ├── focus/               Focus Space
│   ├── core/                Intents, commands, keyboard shortcuts, save coordination
│   └── styles/              Design tokens and stylesheets
├── src-tauri/               Rust backend
│   ├── src/
│   │   ├── knowledge/       Records, aliases, suggestions, tags, relationships and graph
│   │   ├── attachments/     Content-addressed document storage; Word/PowerPoint to text
│   │   ├── reader/          Highlights, annotations, excerpts
│   │   ├── review.rs        SM-2 schedule for highlights, concepts and cards
│   │   ├── backup/          Backup export and safe restore
│   │   ├── vault.rs         Vault folder and Markdown note files
│   │   ├── assistant.rs     Side browser view
│   │   ├── settings/        Preferences and app info
│   │   ├── terminal/        PTY sessions
│   │   ├── migration.rs     Moves data from installs made under the app's previous name
│   │   └── lib.rs           App setup and command registration
│   └── tauri.conf.json
├── tests/                   Frontend test suites
└── .github/workflows/       CI and release builds (Windows and Linux)
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues as described
in [SECURITY.md](SECURITY.md).

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT © Dace contributors. See [LICENSE](LICENSE).
