# Stage 5b: Continuous PDF scroll

## 1. Summary

PDFs now open as a continuous column, with a saved per-document option to
return to single-page view. The continuous viewer keeps lightweight slots for
all pages and mounts canvas and selectable text layers only around the visible
range. It keeps page-relative highlights, search jumps, selection actions and
Speed Read tied to the correct page. The toolbar page follows the page with the
largest visible area, and highlight markers provide direct jumps along the
document.

Migration 12 adds `reading_state.continuous_scroll`, defaulting existing
documents to continuous view. Reading page, zoom, fit width and exact scroll
offset continue to use the per-document reading state.

## 2. Changes

- Added page geometry, viewport range and active-page calculations in
  `src/reader/pdfVirtualization.ts`.
- Added a virtualized continuous PDF view with batched page-size inspection,
  bounded canvas/text layers, scroll restoration, page-aware selection,
  searchable text, scanned-page labels and highlight markers.
- Added a PDF page-view choice to the Reader toolbar and persisted it per
  document through the frontend and Rust reading-state APIs.
- Added migration 12 and upgrade/save/reload coverage.
- Updated the README, contributor and security guides, architecture map,
  changelog and project plan.

## 3. Verification

- `npm ci` — passed; lockfile install completed.
- `npm test` — 186 tests passed.
- `npx tsc --noEmit` — passed.
- `npm run build` — passed; Vite reported its existing large-chunk and
  ineffective dynamic-import warnings.
- `cargo test --manifest-path src-tauri/Cargo.toml` — passed, 94 tests.
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets` — passed;
  25 library warnings, matching the measured main baseline of 25.
- Rust files formatted with rustfmt; `git diff --check` — passed.
- Continuous scroll model tests cover mixed page dimensions, viewport
  overscan, largest-visible-page selection and an 800-page layout.

## 4. Manual desktop checks

The desktop app was not launched. The following still needs a manual check in
the desktop UI:

1. Open an 800-page PDF and scroll from page 1 to page 300, checking for smooth
   scrolling and stable page positions.
2. Confirm only nearby page canvases and text layers are mounted while far
   pages retain their scroll-space height.
3. Add and follow a highlight on page 250; test page selection, excerpt
   creation, selected-passage Speed Read and search-result jumping there.
4. Confirm highlight markers jump to their pages and remain keyboard
   accessible.
5. Restart while positioned inside a page and confirm the exact scroll offset
   is restored. Switch that document to single-page view and confirm the
   preference survives restart without changing other documents.
6. Repeat with a scanned PDF and selectable-text PDF at small and large window
   sizes, in light and dark appearance.

No real Dace library or vault was opened.

## 5. Branch

- Branch: `feat/stage-5b-continuous-scroll`.
- Base includes the Stage 5a merge into `main`.
- Commits:
  - `6a832b1 feat(reader): add virtualized continuous PDF scroll`
  - `3fda9fc docs(reader): record Stage 5b continuous scroll`
- Pushed to `origin/feat/stage-5b-continuous-scroll`.
- No merge request or `main`-branch merge was made.
