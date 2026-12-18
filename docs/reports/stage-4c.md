# Stage 4c report — Configurable fonts

## 1. What changed

- Added Interface, Reading, Headings and Code font roles. Existing `appFont` and
  `textFont` settings remain; older settings receive EB Garamond headings and
  system monospace code defaults.
- Replaced the font selects with searchable native-font pickers. They group
  recently used fonts and Dace defaults, filter by Serif/Sans/Mono, preview
  each choice, virtualize long lists, support keyboard navigation, and reset
  each role independently.
- Sanitized font family names, added a clear missing-font label and fallback,
  and routed application and Reader headings through the Headings role.
- Kept font selection offline. Recently used font names are held locally.

## 2. Files changed or added

- **Settings and font picker:** `src/settings/types.ts`,
  `src/settings/fonts.ts`, `src/settings/settingsSchema.ts`,
  `src/settings/SettingsContext.tsx`, `src/settings/SettingsView.tsx`,
  `src/settings/FontPicker.tsx`, `src/settings/fontPickerModel.ts`,
  `src-tauri/src/settings/mod.rs`, `src/extras/terminal/TerminalView.tsx`.
- **Styles:** `src/styles/tokens.css`, `src/styles/settings.css`,
  `src/styles/reader.css`, `src/styles/rich-editor.css`,
  `src/styles/attachments.css`, `src/styles/knowledge.css`,
  `src/styles/graph.css`, `src/styles/cinematic-home.css`,
  `src/styles/cinematic-overlays.css`,
  `src/styles/cinematic-workspaces.css`.
- **Tests:** `tests/fontPicker.test.ts`, `tests/settingsSystem.test.ts`,
  `tests/typographySystem.test.ts`, `tests/quietUi.test.ts`, `package.json`.
- **Documentation:** `README.md`, `CONTRIBUTING.md`, `SECURITY.md`,
  `CHANGELOG.md`, `docs/PLAN.md`, `docs/ARCHITECTURE.md`,
  `docs/reports/stage-4c.md`.

## 3. Migrations

- No database migration was needed. Font choices are app settings, not SQLite
  data. Normalization adds defaults for `headingFont` and `codeFont` while
  preserving the existing Interface and Reading choices.
- Tested old settings conversion in TypeScript and Rust, including invalid font
  name sanitization and settings persistence.

## 4. Quality checks

- `npm ci` — passed.
- `npm test` — 180 passed, 0 failed.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed. Vite still reports the existing large-chunk and
  ineffective dynamic-import warnings.
- `cargo test --manifest-path src-tauri/Cargo.toml` — 92 passed, 0 failed.
- `cargo clippy --manifest-path src-tauri/Cargo.toml` — passed with 25
  warnings; main baseline was 25.
- `git diff --check` — passed. The typography test scans stylesheets and
  rejects direct font-family stacks.

## 5. What to test by hand in the desktop app

1. Open Settings and find Appearance. Confirm the four font roles are shown.
2. Open Headings, type `gar`, and confirm Garamond fonts remain in the list.
   Hover a result and confirm the preview sentence changes to that typeface.
3. Choose a heading font. Check titles in Notes, Home, Connections, document
   views and Reader, including headings inside a Markdown document.
4. Reopen Headings and choose “Same as Reading.” Change Reading and confirm
   headings follow it. Use “Reset to default” to restore the role defaults.
5. Try the picker with the keyboard: open it, search, move with arrow keys,
   choose with Enter, close with Escape, and close by clicking outside.
6. Change Code and inspect a code block and the Terminal extra. Change
   Interface and inspect buttons and labels.
7. If possible, save a font, uninstall it from the operating system, then
   reopen Dace. Confirm Settings labels it “(not installed)” and the app uses
   a fallback until another font is chosen.
8. Check light and dark appearance and window sizes from 960×600 through
   2560×1440.

## 6. Unverified or risky

- I did not launch the desktop app, inspect the actual system-font list, or
  verify the picker visually at the listed sizes. The required desktop
  acceptance steps above remain for manual testing.
- Browser preview uses a short fallback font list because browser builds do
  not enumerate local fonts. The Rust font enumeration command already
  available to the desktop app is used for the native picker.
- The production build retains its two Vite warnings listed above.
- No real Dace data folders or vaults were accessed.

## 7. Branch and commits

- Branch: `feat/stage-4c-fonts`.
- `a27a580 feat(settings): add four-role font picker`
- `docs: record Stage 4c fonts` (this report).
- Push the completed branch after this report commit; do not merge it into main.
