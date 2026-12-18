# Quality pass: shortcuts, full screen and window sizes

This document records a round of testing on Dace's layout and keyboard
behaviour: what was checked, what was broken, why, and how it was fixed. It
also lists what still needs checking by hand, mostly on Linux, and the known
limits that remain.

Branch: `fix/full-screen-and-shortcuts`.

---

## How it was tested

| Check | How |
|-------|-----|
| Layout at many window sizes | Every workspace (Home, Knowledge Desk, Graph, Reader, Settings, Terminal) was opened at 960×600 (the smallest window Dace allows), 1280×820 (the default), 1366×768 (a common laptop), 1920×1080 and 2560×1440. A script flagged button labels that wrapped onto two lines, text cut off by its box, controls pushed off-screen, and pages that scrolled sideways. |
| Focus Space (full screen) | Focus Space was turned on, then every shortcut was pressed inside it, and the same layout checks were run again at 1920×1080. |
| Shortcuts | Each shortcut was pressed in each workspace, inside and outside text fields. |
| Desktop-only behaviour | A desktop development build was run with a separate, empty data folder, so no real notes were touched. It could not be driven automatically; see "Not yet tried in the desktop window" below. |
| Code review | The keyboard handling, full-screen code, side browser, terminal and the Rust window commands were read for Windows- or Linux-only assumptions. |
| Automated tests | `tests/shortcutsAndLayout.test.ts` is new. It covers the key rules, the rail sizing and the naming fixes below. 125 frontend tests pass. |

---

## Problems found and fixed

### Shortcuts

**1. Ctrl+Shift+R, F5 and Ctrl+R reloaded the whole app.**
Dace runs inside a browser engine: WebView2 on Windows, WebKitGTK on Linux.
That engine keeps its own browser keys unless the app claims them. Ctrl+Shift+R
is only Speed Read when a document is open in the Reader, so on Home, the Desk
or an empty Reader it fell through to a hard reload, throwing away anything
not yet saved. F5 and Ctrl+R did the same. Ctrl+P opened a print dialog for the
app itself, Ctrl+F opened a find bar, and F7 switched on caret browsing.
*Fix:* release builds now claim F3, F5, F7, Ctrl+R, Ctrl+P, Ctrl+F, Ctrl+G,
Ctrl+H and Ctrl+J. In the Reader, Ctrl+Shift+R always means Speed Read; with no
document open it says "Open a document first to use Speed Read" instead of
reloading. Development builds keep F5 and Ctrl+R so the page can still be
reloaded while working on the app.
*Files:* `src/core/keyRules.ts` (`isBrowserEngineKey`),
`src/core/useKeyboardShortcuts.ts`, `src/reader/ResearchReaderView.tsx`.

**2. The side browser shortcut did nothing in Focus Space.**
The panel was hard-wired to close whenever Focus Space was on
(`open={isAssistantOpen && !isFocusSpace}`). Ctrl+Shift+A and the command
palette entry changed the setting, but nothing appeared.
*Fix:* the side browser now opens in Focus Space too, docked beside the page.
*File:* `src/workspace/WorkspaceShell.tsx`.

**3. Ctrl+Shift+A could call an out-of-date handler.**
The keyboard hook's dependency list left out `onToggleAssistant`, so the
listener could keep an old copy of the function.
*Fix:* added to the dependency list. *File:* `src/core/useKeyboardShortcuts.ts`.

**4. Escape was taken away from everything else.**
The app swallowed every Escape press, even when it had nothing to close, so
menus and editors that listen for Escape could miss it.
*Fix:* Escape is only claimed when it closes an overlay or leaves Focus Space.

**5. Alt+1 to Alt+6 failed on some keyboard layouts.**
The check read the character typed. On layouts where the number row types
other characters (French AZERTY types `&`, `é`, `"` …) nothing happened.
*Fix:* the physical key is matched first (`Digit1` … `Digit6`).
*File:* `src/core/keyRules.ts` (`altDigitActivity`).

**6. App shortcuts were swallowed inside the Terminal.**
The terminal component (xterm.js) stops every key it handles, so with the
terminal focused, F11, Alt+1–6, Ctrl+Shift+P, Ctrl+Shift+A, Ctrl+Shift+L and
Ctrl+Shift+F never reached the app.
*Fix:* those app-only combinations are handed back to the app. Keys a shell
uses stay with the shell: Ctrl+K, Ctrl+R, Ctrl+B, Ctrl+N, Ctrl+O, Ctrl+S, plus
Ctrl+Shift+C and Ctrl+Shift+V for copy and paste.
*Files:* `src/core/keyRules.ts` (`isAppShortcutInTerminal`),
`src/extras/terminal/TerminalView.tsx`.

**7. After Ctrl+N, typing went nowhere.**
A new record opened, but nothing had focus, so you had to click before typing.
*Fix:* a new record opens with its title selected, ready to type over.
*Files:* `src/knowledge/KnowledgeDesk.tsx`, `src/knowledge/RecordEditor.tsx`.

**8. Fast typing after Enter in the title stayed in the title.**
Enter moves to the body, but the editor waited one frame before taking
focus, so keys typed in that frame were added to the title.
*Fix:* the body takes focus immediately. *File:* `src/editor/RichTextEditor.tsx`.

### Full screen (Focus Space)

**9. Dace could get stuck in Focus Space after leaving full screen another way.**
Dace only listened for the browser's `fullscreenchange` event, which a native
window never sends. Leaving full screen through the window manager (on Linux,
GNOME's or KDE's own full-screen key) or through Windows Snap left Focus Space
"on", with the top bar and window buttons still hidden.
*Fix:* Dace now watches the native window's resize events and notices when
full screen ends. It waits a moment after entering, so the resizes caused by
switching on don't count as leaving, and it only does this when the window
really went full screen.
*File:* `src/focus/FocusSpaceContext.tsx`.

**10. The full-screen commands ran on the main thread.**
`set_fullscreen`, `is_fullscreen` and `toggle_fullscreen` were synchronous Rust
commands. The project rule (CONTRIBUTING.md) is that window work runs in
`async` commands so it never blocks the window; blocking is a known source of
freezes, particularly on Linux.
*Fix:* all three are `async` now. *File:* `src-tauri/src/lib.rs`.

### Layout and naming

**11. The navigation rail's last icon sat under its footer buttons.**
The rail's curve and icon positions were fixed for a 640px-tall rail. At the
smallest window size the rail is 552px tall, so Settings was drawn over the
"Workspace details" and "Collapse" buttons, and its highlight seemed to land
on the wrong icon.
*Fix:* the rail measures its own height and pulls the curve and icons up to
fit, drawing at the right size from the first frame.
*Files:* `src/workspace/WorkspaceRail.tsx`, `src/workspace/workspaceNavigation.ts`
(`railScale`), `src/styles/cinematic-shell.css`.

**12. Home was cut off at the smallest window size.**
Home switched to one column below 980px of window width. At 960×600 the
stacked layout was taller than the window, the greeting was jammed under the
top bar, and the Desk/Reader/Graph buttons fell off the bottom.
*Fix:* the two halves stay side by side down to 860px, and the clock scales
with the window's height as well as its width.
*File:* `src/styles/cinematic-home.css`.

**13. Buttons and labels squished onto two lines.**
- Graph: "+ New Concept" and "+ Create First Concept" wrapped.
- Settings: the menu labels "Documents & storage" and "Backup & recovery" wrapped.
- Reader: the empty state read "Import documentCtrl O", with no gap.

*Fix:* these buttons and labels no longer wrap, the Settings menu widens to
fit its longest label, and the Reader button has a gap before its shortcut.
*Files:* `src/styles/knowledge.css`, `src/styles/settings.css`,
`src/styles/reader-adaptive.css`.

**14. Settings stretched across very wide screens.**
At 2560px, each switch and dropdown sat far from its label.
*Fix:* the Settings content is at most 920px wide. *File:* `src/styles/settings.css`.

**15. The same place had different names.**
Home was called "Workspace" in the rail, the top bar and the Settings
dropdown, and "Workspace Home" in the details panel. Settings showed the raw
id ("reader") for the last active workspace. The Graph talked about
"Concepts" and a "Knowledge Cosmos" while the rest of the app says "records".
*Fix:* one list of names (`ACTIVITY_NAMES` in
`src/workspace/workspaceNavigation.ts`) is used everywhere; Home is "Home",
and the Graph says "record". The Outline's empty hint no longer mentions
heading buttons, which were removed earlier; it now says to select a line and
choose a heading.

---

## Still to check by hand

These need a real machine and couldn't be verified here.

- **Linux, everything.** No Linux machine was available. CI builds the Linux
  packages but only runs the tests; nothing opens the app. Please check on a
  real distribution, ideally both GNOME and KDE:
  - The window can be resized by dragging its edges (Dace draws its own title
    bar, so the window manager's frame is turned off).
  - Double-clicking the top bar maximises, and dragging it moves the window.
  - F11 enters and leaves Focus Space, and the window manager's own
    full-screen key leaves it cleanly (fix 9).
  - The side browser appears in the right place and follows resizes. Embedded
    webviews on Linux are the least-tested part of Tauri.
  - The Terminal starts your `$SHELL`, and Alt+1–6 work while it is focused.
- **Windows with display scaling at 125% or 150%.** The side browser's
  position is worked out from the page's coordinates; check it lines up.
- **A record and a PDF open together in Focus Space at 1920×1080**, with the
  side browser open.

### Fixed later: the re-render loop ("Maximum update depth exceeded")

In the desktop development build, React twice logged "Maximum update depth
exceeded" right after the app opened, then stopped on its own. It was later
reproduced in the browser build: open the Knowledge Desk, create a record,
open its Documents panel (paperclip), switch to the Reader and back. That
logged hundreds of errors.

**Cause.** The writing editor (`src/editor/RichTextEditor.tsx`) re-renders on
every editor transaction so its toolbar buttons stay up to date. Its selection
toolbar (Tiptap's `BubbleMenu`) sends a transaction of its own whenever its
settings change, and those settings were rebuilt on every render. So each
render made a transaction, and each transaction made a render.

**Fix.** The toolbar gets a fixed plugin key, and the editor skips re-rendering
for transactions that carry it; they change nothing on screen. The editor's own
options (extensions, attributes) are also built once instead of every render.
The link box now focuses itself when it appears, rather than relying on the
extra renders the loop used to cause.

**Checked.** The steps above now log no errors; selecting text shows the
toolbar; the link box takes the cursor and applies a link. Covered by test 11
in `tests/knowledgeStudio.test.ts`. Not yet re-checked in the desktop window.

### Not yet tried in the desktop window

The development build could not be brought to the front for automated
testing, so these were checked in the browser build and in code only:

- The side browser opening inside Focus Space (fix 2).
- Leaving native full screen with Windows Snap or Win+Down (fix 9).
- App shortcuts while the Terminal has focus (fix 6).
- F5, Ctrl+R and Ctrl+Shift+R being blocked (fix 1). This only applies to
  release builds, so try it in an installed build.

### Manual checklist

Run through this on each platform before a release.

1. Shrink the window to its minimum. Every workspace fits, no label wraps, and
   the rail's Settings icon sits above its footer buttons.
2. Press F11. Then try Ctrl+K, Ctrl+Shift+P, Ctrl+B, Ctrl+Shift+A, Alt+1…6,
   Alt+Shift+1…3 and Ctrl+Shift+L. Each one works.
3. Press Esc with the palette open: the palette closes. Press Esc again:
   Focus Space ends.
4. Enter Focus Space, then leave full screen with the system's own key or by
   snapping the window. Dace leaves Focus Space too.
5. On Home and the Desk, press Ctrl+Shift+R, F5 and Ctrl+R. The app must not
   reload.
6. Press Ctrl+N and start typing straight away. The text becomes the title;
   press Enter and keep typing to fill the body.
7. In the Terminal, Ctrl+R searches the shell's history, and Alt+1 still goes
   Home.

---

## Known limits

- **Shortcuts don't work while the side browser has focus.** The side browser
  is a separate native web view showing someone else's site. Dace gives those
  pages no access to the app, on purpose, and that also means it can't hear
  keys pressed inside them. Click anywhere in Dace (outside the side browser)
  and the shortcuts work again. The panel's own buttons, including close,
  always work.
- **In the Terminal, Ctrl+K, Ctrl+B, Ctrl+N, Ctrl+O and Ctrl+S go to the shell**,
  because shells use them. Use the top bar or the navigation rail instead.
- **Below 1180px wide, a Knowledge Desk side tool floats over the page**
  instead of sitting beside it. With the library also open at the minimum
  window size, the page is narrow; close one of the two for more room.
- **macOS is not built or tested.** Shortcuts use Cmd there in the code, but
  nothing has been checked.
