# Changelog

All notable changes to Dace are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and Dace uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [0.3.0] — 2026-12-22

### Added
- **Tend: what to connect next.** A list beside the Connections map with
  suggestions that would join separate islands or far-apart notes, notes that
  are not linked yet (each with its best suggestion), keystone notes that alone
  hold an island together, and islands that keep being suggested together.
  Islands are named after their most linked note on the map, and a note's
  suggestions now say what each link would add. Everything comes from saved
  links and stored scores.
- **A new Connections map.** Notes that are linked form separate islands with
  room between them, instead of one clump in the middle. Labels never overlap,
  note kinds have their own shapes, and the layout is kept between visits:
  new notes settle next to what they link to, and **Arrange** tidies an island
  or the whole map, with undo.
- **Five ways to look at your notes.** Atlas (everything), Focus (one note and
  its neighbours, a step at a time), Path (how two notes connect through saved
  links), Structure (Part of, Example of, Builds on and Depends on as a tree)
  and Timeline (when notes and links were made).
- **Honest link styles.** Saved links are solid, mentions are hairlines,
  similar-meaning suggestions are violet dashes that grow stronger with their
  score, and other suggestions are amber dots. Accepted suggestions keep a
  small mark showing where they came from.
- **View panel and inspector in Connections.** Show saved links or
  suggestions only, hide link kinds or note kinds, set the similarity
  threshold, and filter by relationship. Select a note to see its links and
  suggestions with scores, accept or dismiss them, and see which passages made
  two notes similar.
- **Meaning search controls.** Settings → Extras shows indexing progress and
  lets you pause, resume or re-index, or remove the model.
- **Meaning search and related notes.** After confirmation, Dace downloads a
  verified local model. Search can find notes and highlights by meaning, and
  Related can suggest similar notes. Text stays on this computer.
- **Daily review.** Return to up to five due highlights, concept notes and
  `Question == Answer` cards from Home. Rate Again, Hard, Good or Easy; recall
  mode hides PDF highlights until revealed.
- **Note connections.** Notes suggest links from whole-word title or alias
  mentions, shared documents, groups and highlights. Review each suggestion,
  accept it with a relationship type, or dismiss it. Connections can show
  suggestions as dashed lines; exact title matches can be linked automatically
  in the optional Auto-link setting.
- **Reader known ideas.** Turn on underlined note titles and aliases in PDF
  pages; hover for a note preview and click to open the note beside the page.
- **Note aliases.** Add alternate names in the note Info panel to improve
  suggestions and Reader matches.
- **Continuous PDF reading.** Scroll through a document as one column, with
  nearby pages rendered on demand, page-aware highlights and search jumps,
  scrollbar highlight markers, and a remembered single-page option per file.
- **Search everything.** `Ctrl+Shift+F` or Search in the `Ctrl+K` palette
  finds documents, notes, highlights and comments, plus indexed document text.
  Results open at the matching document page. A local background index resumes
  after restart; scanned PDFs report when they have no searchable text.
- **Four font roles.** Choose separate local fonts for the interface, reading,
  headings and code. The font picker supports search, category filters,
  recently used fonts, previews and reset-to-default controls.
- **Optional Extras.** Terminal, Side browser and Speed Read can be switched
  on in Settings → Extras. They start off and load their interface only when
  enabled; older Terminal and Side browser preferences are carried forward.
- **A smaller Reader panel.** The side panel now has Notes, Highlights and
  Outline. Open document details from the toolbar menu, and follow linked notes
  from the note itself.
- **Clearer note connections.** Notes side tools are Outline, Links and Info.
  Open Connections centred on the note you are working on.
- **Note types.** Filter notes by All, Source notes, Concepts or Inbox. Reader notes stay connected to their source document, and notes made from excerpts are marked as concepts.
- **Wiki links.** Type `[[` in a note to find and link another note. Click a link to open its note; missing links can create a note. Rename a note and choose to update matching links. Linked notes appear in **Mentioned in** and the Knowledge Graph.
- **Quick capture.** Press `Ctrl+Shift+N` anywhere to add a line to Inbox without leaving the current view.
- **Document tags.** Add tags from the Reader's Info panel or a document's
  right-click menu. Tags appear on document rows, can be searched by name and
  filter the documents panel and Library.
- **Notes in groups.** The Knowledge Desk shows the same groups as the Library.
  Drag notes into a group or right-click to add them; a group keeps its
  documents and notes together in labelled sections. New notes join the
  selected group.
- **Documents panel.** Press `Ctrl+Shift+E`, or the button in the top bar, to
  open your documents beside any workspace, including the Reader. Clicking a
  document opens it where you stopped reading, and the panel stays open
- **Library.** The same documents at full size, with status, progress, last
  opened and highlight count
- **Groups.** Put documents into groups up to three levels deep, such as
  Novels › African. A document can be in several groups. Select several with
  `Ctrl`- or `Shift`-click and drag them onto a group, or right-click them.
  Deleting a group never deletes documents, and can be undone
- Automatic groups: Continue reading, Recently added, Not in any group, By
  type, and Done
- Search in the panel and the Library by title, author, file name or group,
  ignoring capitals and accents
- `Ctrl+P` opens any document by name and shows the group it is in
- Importing while a group is selected, or dropping files onto a group, adds
  them to that group
- Groups are part of backups and come back when one is restored
- The Reader remembers where you were in each document, including
  the page, zoom, fit width, scroll position and layout. Reading positions are
  stored in the library database, included in backups, and flushed when Dace
  closes
- Large PDFs up to 500 MB can be read in Dace without being copied through a
  base64 data URL
- Document details now include a title and author. Word and PowerPoint files
  import the title and author from their document properties, and both can be
  corrected from the Reader's Info tab or the attachment details window. The
  title is shown across the Reader, Knowledge Desk, previews and excerpts while
  the original filename stays visible. Existing documents receive titles
  derived from their filenames
- Import several documents at once from the file picker, by dropping files on
  the Dace window, or by path. A summary notice reports imported files and
  duplicates, with an **Open** action for the first imported document

### Changed
- **Fonts say what they are and change only what they name.** Four settings:
  Interface, Notes and documents, Titles and headings, and Code. The defaults
  are now the system's own sans-serif, serif and monospace fonts, which always
  render as named. The old defaults, Inter and EB Garamond, were never shipped
  with Dace, so most computers showed a different font than Settings named.
  Settings saved with those defaults move to the system fonts once; a font you
  choose later is kept. **Same as** choices follow the setting they name, a
  live sample shows where each font is used, and **Use default fonts** resets
  all four. File names, list titles, search results and empty states no longer
  change with the title or reading font, and Connections labels follow the
  Code font as well as the Interface font
- The README describes the app as it is now, with screenshots
- The workspaces are now named **Notes** and **Connections**. Alt+1 through
  Alt+6 follow Home, Library, Reader, Notes, Connections and Settings.
- The rail shows Home, Library, Reader, Notes and Connections, with Settings
  at the bottom; Terminal is available through Extras and the command palette.
- The Reader's document list is replaced by the documents panel
- Reader layouts are now called **Read**, **Study** and **Write**, and Dace is
  described as a space for learning. Saved layouts are kept
- The Reader and the document preview show Markdown, Word and
  PowerPoint files formatted: real headings, bullet and numbered lists,
  tables, quotes (speaker notes) and bold, italic, underline and highlight,
  instead of raw `#`, `|` and `**` characters. Highlights and excerpts work as
  before. Plain text, JSON and CSV files are still shown exactly as written
- Right-clicking no longer opens the browser engine's own menu (Back,
  Refresh, Save as, Print), whose Refresh reloaded the app. Text fields,
  editors and selected text keep it for Cut, Copy and Paste

### Fixed
- A collapsed navigation rail now opens as a flyout that closes when you click
  outside it, press Esc or choose a workspace. The pin keeps it open
- Search fields show one focus outline instead of a second box inside them
- The notes list is called **All notes** (it was also called Library), and
  untitled notes read "Untitled note" everywhere
- Connections previews showed raw `<u>` tags and Markdown markers
- Three loading labels showed "â€¦" instead of "…"
- Empty lists explain why they are empty (search, tag, group or no documents)
- Settings → Extras showed meaning search status as unreadable text
- The window can be dragged from empty areas of the top bar and Reader toolbar
  without making buttons or fields start a drag
- The floating navigation rail overlay closes when you click outside it or
  choose a workspace
- A restored reading position now applies after the PDF has loaded, including
  when only the scroll position changed
- Knowledge Desk: after opening a record from Home, the Reader or the Graph,
  choosing another record in the Library opened it for a moment and then
  jumped back. The record you pick now stays open
- Library and Home previews showed underlined text as raw `<u>…</u>` tags
- Speed Read no longer reads out `<u>` tags and hidden excerpt markers

---

## [0.2.0] — 2026-12-04

### Added
- The Research Reader opens Word (`.docx`) and PowerPoint (`.pptx`) files
  inside Dace, with no other app needed. The text is shown with headings,
  lists and tables; slides appear one after another with their titles and
  speaker notes. Highlights, the outline, Speed Read and notes work as they do
  for Markdown. Layout, fonts and pictures are not reproduced, and the older
  `.doc` and `.ppt` formats are not supported (re-save them from Office)
- `Ctrl+O` and the import dialog list Word and PowerPoint files; their file
  badges read WORD and SLIDES

### Fixed
- The writing editor could get stuck re-rendering itself ("Maximum update
  depth exceeded" in the developer console), most often after opening a
  record's Documents panel and switching views. It no longer re-renders for
  the selection toolbar's own bookkeeping
- The link box in the selection toolbar now always takes the cursor when it
  opens
- Linux: opening the side browser (ChatGPT, Gemini, …) pushed the whole app
  into a strip at the top of the window, with the site filling the rest. The
  side browser now sits in its panel, as on Windows and macOS
- Home: with the side browser open, the large clock ran into the "Start your
  first record" card. Home now sizes and stacks by its own width instead of
  the window's
- `Ctrl+Shift+A` now closes the side browser after you've clicked or typed
  in it; before, the site kept the key and nothing happened. Typing goes
  back to Dace once the side browser closes
- Speed Read: the focus letter is no longer underlined and bold, and the
  tokens around it are no longer greyed out. The word sits still on a fixed
  centre mark, with only the focus letter in the accent colour. With 2–5 word
  chunks the whole phrase is shown as plain text
- Speed Read: Markdown and Word/PowerPoint markup (`#`, `**`, list bullets,
  table pipes, link addresses) no longer flashes past as words
- Speed Read: pauses briefly at the end of sentences and clauses and on long
  words; the speed box can be typed into; changing the chunk size keeps your
  place; the word count and time left sit under the progress bar

---

## [0.1.1] — 2026-12-01

### Fixed
- `Ctrl+Shift+R`, `F5` and `Ctrl+R` reloaded the whole app (losing unsaved
  work) outside the Reader; the browser engine's print, find and caret keys
  are now claimed too
- The side browser could not be opened in Focus Space
- Dace stayed in Focus Space after full screen was left another way (the
  window manager's own key on Linux, Windows Snap)
- App shortcuts (`F11`, `Alt+1`…`6`, `Ctrl+Shift+P/A/L/F`) did nothing while the
  Terminal had focus
- `Alt+1`…`6` failed on keyboard layouts whose number row types other
  characters
- After `Ctrl+N`, typing went nowhere; new records now open with the title
  ready, and fast typing after Enter lands in the body
- At the smallest window size the rail's Settings icon sat under its footer
  buttons, and Home was cut off at the bottom
- Buttons and Settings menu labels wrapped onto two lines; Settings stretched
  across very wide screens
- Home was called "Workspace" in some places; Settings showed raw ids; the
  Graph said "Concept" where the rest of the app says "record"

---

## [0.1.0] — 2026-11-27

### Added

**Writing**
- Rich-text editor for Knowledge Desk records and Reader notes: text is written
  and shown formatted, never as Markdown symbols
- Selection toolbar for formatting: bold, italic, underline, strikethrough,
  highlight, inline code, links, headings, bulleted, numbered and check lists,
  quotes, and clear formatting
- Typed Markdown still converts once complete (`# `, `- `, `> `, `**bold**`,
  `*italic*`, `==highlight==`); notes are still stored as Markdown

**Library and data**
- Vault folder (Settings → Documents & storage): imported documents live in
  `<vault>/Documents`, and every note is mirrored as a readable Markdown file
  in `<vault>/Notes`, kept in sync on save, rename and delete
- Delete a note from its library row and an imported document from the
  Reader's document picker
- Backups are saved as `.dacebackup` files; older `.ndarchive` backups still
  restore

**Reading and research**
- Side browser (`Ctrl+Shift+A`): ChatGPT, Gemini, Perplexity or any site
  docked beside notes and papers, resizable, with sign-ins remembered
- Reader drawer with Note, Passages, Outline, Links and Info views
- Speed Reader for selected passages, documents, highlights and the current
  PDF page (`Ctrl+Shift+R`)

**App**
- Signed automatic updates from GitHub Releases, with Check for updates and
  Install and restart in Settings → About
- Light and dark mode (`Ctrl+Shift+L`), with a light-mode logo variant
- Settings for typography, layout, startup, editor, documents and backups,
  including app and text fonts chosen from the fonts installed on the device
- Workspace breadcrumb in the top bar (`DACE / <Workspace>`) and hash-based
  routing between workspaces
- Builds for Linux (`.deb`, `.rpm`, AppImage) alongside Windows (MSI, setup)
- CI that runs the frontend tests, type-check, production build and backend
  tests on Windows and Linux for every push and pull request
- Release workflow that builds installers, signed update packages and
  `latest.json` into a draft GitHub release when a version tag is pushed
  (see `RELEASING.md`)

### Changed
- Knowledge Desk: docked library, a single slim bar above the page, a page that
  grows with its text, and one side tool at a time
- Research Reader: quiet toolbar, icon-driven drawer, full-height note page,
  and a Writing layout with a small link back to the document
- Home: large clock with the greeting above and the date beneath, beside one
  clean area for continuing and recent work
- Dark mode uses neutral graphite greys instead of warm brown
- The window opens at 1280×820, centred, with a 960×600 minimum
- Quiet visual style across the app: flat surfaces, hairline structure, one
  accent colour, an 11px minimum text size and a measured reading column
- Command Palette and Shortcut Reference close when the backdrop is clicked
  and have scrollable lists

### Fixed
- PDFs could not open in release builds (the content security policy blocked
  loading the file); documents are now passed directly and previews use local
  blob URLs
- "Delete record" did nothing: a dialog opened from a menu click was closed by
  that same click
- "New record" from Home opened a different note
- `Ctrl+O` in the Reader jumped to the Knowledge Desk and attached the file to
  the note open there
- The document picker was hidden behind the note in the Reader's Writing layout
- Content, including Settings labels, slid under the navigation rail's curve,
  and the main area could scroll sideways to expose hidden panels
- Internal reader-note link tags appeared as tag chips and filters
- Bold applied after a double-click included the trailing space
- The clock showed a slashed zero
- Delete actions report failures, and a failed file delete keeps the library
  entry so it can be retried
- Modal backdrops no longer let clicks fall through to the window controls
- Remaining traces of the app's previous name were removed (data from older
  installs is still migrated automatically)

---

## [0.1.0-alpha] — 2026-11-23 (not tagged)

### Added
- Rebrand to **Dace** with automatic migration of data from installs made under
  the previous name
- **Knowledge Desk**: write, search, tag and link SQLite-backed records
- **Research Reader**: import PDFs, highlight passages, write study notes and
  connect excerpts to records
- **Knowledge Graph**: interactive force-directed graph of records and their
  relationships
- **Terminal**: shell embedded in the workspace (via `portable-pty`)
- **Backup and restore**: one-click archive export with SHA-256 fingerprints,
  validated before restore
- **Focus Space**: distraction-free full-screen mode
- **Command Palette** (`Ctrl+K`) and **Shortcut Reference** (`Ctrl+Shift+P`)
- **Managed documents**: content-addressed storage with de-duplication
- Workspace intents for cross-view communication, and a save registry that
  flushes unsaved work before the window closes
- Autosave for records and reader notes

### Infrastructure
- Tauri 2 desktop shell with custom window decorations
- SQLite via `rusqlite` (bundled) in a single user-owned database file
- Rust and frontend test suites (Node's built-in test runner)
- Release profile with LTO and `codegen-units = 1`
