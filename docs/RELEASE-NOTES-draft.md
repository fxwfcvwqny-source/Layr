# Layr 3.13.0 (unreleased)

- Word: draw on the pages with the pen ("Edit", pencil button; colour and width as in PDFs). Strokes are saved in the `.docx` as floating pictures attached to the nearest paragraph (strokes drawn in quick succession share one); undo works, and it is in the PDF export. The select button (pointer) next to the pencil moves, resizes (corners) and deletes drawings afterwards; pictures that were already in the document cannot be selected with it. Text boxes: pick "Text" next to the shapes, click on the page and type (Ctrl+Enter or a click beside it takes it in, Esc drops it); double-click it with the select button to edit it again, also after saving and reopening. In the file a text box is a picture whose description holds the text, so Word shows it but cannot edit its text. Not yet: drawing in headers and footers. While typing, a drawing follows its paragraph at the next pause (longer for large documents).
- Word: next to the pen, lines, arrows, rectangles and ellipses (Shift: 15° steps, square, circle). They are saved like pen strokes, as pictures, so they can be moved, resized and deleted the same way.
- Word: the text of a letter goes around text frames (address block, information block) instead of running underneath them, and on the first page the page breaks make room for them.
- Known limit: frames on page 2 or later of a full page get no room; the text there can still run underneath them.

# Layr 3.12.0 (unreleased)

## Highlights

- Safer saving: files changed by another program are not silently overwritten.
- Pen strokes are no longer cut off by a resting palm.
- Markdown: read, edit, autosave. Word (.docx): real pages, text editing, saved as a copy.
- Network plan and Gantt chart with critical path.
- Drag a tab out of the window to get a window of its own (PDF, Markdown and Word).
- Move objects between pages; delete table rows and columns.
- Dictation: Parakeet Ultra is the new default, Whisper turbo the other choice, with preferred languages.
- Open Markdown and Word files with Layr from the file manager.
- Notes and tasks for Markdown and Word files; handles on the side bars.
- Word: new documents, export as PDF, recovery after a crash.

Versions 3.10.1 to 3.11.0 were not published; everything since 3.10.0 is listed here.

## Data safety fixes

- Closing, switching tabs, opening files and autosave no longer lose changes or write one document into another file.
- Edits made while a document loads, is rebuilt, saved or recognised are kept or briefly blocked.
- Pen drawing is no longer cut off by a resting or lifting palm.
- A PDF or Markdown file changed by another program (e.g. a sync client) is no longer silently overwritten: autosave leaves it alone and says so, saving asks first.
- A failed autosave (PDF or Markdown) is tried again with growing pauses until it works, and you are told once.

## New

- A saved, unchanged tab (PDF, Markdown or Word) can move into its own window: drag it out of the window, or right-click it and choose "Open in new window". A dragged tab opens at the mouse pointer. Esc cancels; dropped close to the edge the tab still docks side by side. A file is only ever open in one window: opening it elsewhere brings that window to the front. Installing an update needs all other windows closed.
- With several windows, a saved tab can move into another one: drag it onto that window's tab bar, or right-click it and choose the window under "Move to another window". A window whose last tab moved away closes. Dragging onto a tab bar is not available with native Wayland; the menu works there too.
- Markdown tabs save automatically while "Automatic saving" is on (the default): 2.5 seconds after the last input, at the latest after 10 seconds, straight into the `.md` file. Layr never does this when the file was changed or removed by another program, has mixed line endings, is write-protected or the text is completely empty; it says so once and the tab stays unsaved.
- Unsaved Markdown text that could not be saved (or with automatic saving off) is kept as a local draft and comes back after a restart, a crash or when you open the file again. Automatic saving of that tab is paused until you save it once yourself.
- Task boxes (`- [ ]`) in a Markdown file can be ticked in the reading view; the change goes into the text, so Ctrl+Z in "Edit" takes it back. It also works in the right column of the split view: the tick goes into the document shown there, and undo and save with the focus on the right belong to that document until you click or draw on the left.
- Word reader: open a `.docx` file (*File → Open*, Ctrl+O or drop it) read only in its own tab. It is shown on real pages with text boxes and columns in place, and its text can be edited (bold, italic, underline, lists, undo); *Save a copy* writes a new file. Layr never changes the opened Word file; files with macros and the old `.doc` format are not opened. If a file cannot be shown that way, a simple reader takes over (also used in the split view): the text stands on white sheets with the page size and margins of the document, with its alignment, indents, spacing, empty lines, list markers and table lines; a manual page break starts a new sheet. There, text boxes are shown as text above their paragraph, and tab stops, columns, headers and footers, fonts and font sizes are not taken over.
- One *Open* for everything: the menu entry, Ctrl+O and the file dialog take PDF, Markdown and Word files; the separate entries for Markdown and Word are gone.
- The "+" in the tab bar offers *Open* and *New sheet* (a blank PDF in a new tab). *New sheet* and Ctrl+Alt+N now also work while a Markdown or Word tab is in front.
- Markdown pages follow the sheet colour (white, paper, grey, mint, night) like PDF pages, whatever the design of Layr. *Customize design → Sheet on screen → Markdown page* offers "Always dark" as an extra choice.
- The save state of Markdown tabs ("Read only" for a Word file that cannot be edited) stands in the header next to the file name, as for a PDF.
- "Save" and "Save as" of a Markdown tab moved from the bar below the tabs to the header, where a PDF has its save button.
- Fewer messages: opening a PDF saved with Layr no longer announces that its annotations are editable, and *Customize design → Notifications → Show hints* turns off tips and confirmations. Errors, warnings and everything about saving are always shown.
- Markdown reader: open a `.md` file (Ctrl+O, the "+" tab, or drop it) in its own tab. It shows headings, lists, tables, code, quotes and links; raw HTML is shown as text. "Edit" shows the source and saves it as `.md` (a BOM is kept; files with uniform LF or CRLF line endings keep them; mixed endings are unified to the majority style, with a notice; files with CR-only endings are saved with LF; the file is replaced atomically, and Layr asks before overwriting a file that was changed by another program). A link opens in the system browser only after you confirm the address (https, http and mailto only; a warning shows for addresses in the local network). Shift+click copies the address.
- Markdown and Word files can be opened with Layr from the file manager: on Windows under "Open with" for `.md`, `.markdown` and `.docx`, where Layr can also be chosen as the default; on Linux through the desktop entry. The installer only adds this choice and does not change your default program (Word files stay with Word unless you choose otherwise).
- Network plan (tool "Netzplan"): enter activities with duration and predecessors, Layr calculates earliest/latest start and end, total and free float and the critical path (IHK notation) and places the plan as nodes with arrows on the sheet. Editable again via "Edit network plan" (object bar or context menu); the table can be pasted from or copied as CSV.
- Gantt chart (tool "Gantt-Diagramm", next to "Netzplan"): enter tasks with duration, predecessors, earliest start, lag, milestones, progress and responsible person. Layr calculates the schedule and places bars on a time axis (periods, days, weeks with ISO week numbers, or months, optional start date). Options: critical path in red, free float (dashed), progress, dependency arrows, grid, legend, title and a cut-off date line with "Today".
- A Gantt chart can be edited again ("Edit Gantt chart" in the object bar or context menu). Applying replaces the whole chart in one undo step; manual moves are lost.
- A Gantt chart can be created from a network plan ("As Gantt chart" in the object bar, or "Load from network plan" in the Gantt dialog). The network plan stays unchanged.
- New fill "solid" for rectangles and symbols (used by the Gantt bars). Older Layr versions draw such shapes as an outline only.
- Network plan: nodes use the school format (FAZ | duration | FEZ, number | name, SAZ | float | SEZ); arrows are routed between the nodes. Nodes get wider for long activity names when the plan is scaled down.
- IT calculator: signed hex and binary input with automatic width uses the typed digits (for example `FFFF` is 16 bit and -1); the typed-digit width applies only without a leading plus and up to 64 bit.
- Tables: mark rows (menu or Alt+Arrow) and delete them with Del or Backspace. Tables generated by the network plan or Gantt chart are protected. With all rows marked, Del shows a hint instead of deleting the table.
- Objects can be moved to another page (context menu, Alt+Shift+PageUp/PageDown). The stacking order is kept, groups move as a whole, a group with a locked member stays, and moving onto a duplicated page gives the moved objects fresh ids. Toasts explain when nothing moved or when a redaction went along.
- Objects can be dragged across a page boundary onto another page (the target page is outlined, Esc cancels, one undo step).
- Tables: mark columns (handle above the column, menu, or Alt+Arrow left/right) and delete them with Del or Backspace.
- Dictation: two speech models to choose from under *Settings → Writing & spelling → Dictation*: Parakeet Ultra (new default, by Moondream, based on NVIDIA Parakeet v3) and OpenAI Whisper turbo (more languages; needs over 2 GB of memory and is slower; when German and English are mixed in one breath, one language may get lost). For Whisper you can tick preferred languages: with one ticked it always uses that language, which helps against unwanted translation; with several it keeps to those. Each one is downloaded only after you agree. Parakeet v3 is no longer offered for download; an installed one keeps working, Layr offers the switch to Ultra, and afterwards v3 can be removed in the settings.
- Dictation: the models are downloaded from Layr's own repository (the sherpa-onnx packages, as downloaded on 2026-12-25), failures show clear messages, and "Load model from file" installs it offline with the same checks.

- File type icons (Windows): PDF, Markdown and Word files that open with Layr show the Layr symbol with a PDF, MD or DOCX tag.
- Handles at the edge of the side bars fold the page previews, the side panel and the notes in and out.
- Markdown and Word files have notes and tasks of their own. They are stored in Layr on this device, not in the file, and go along on "Save as".
- Word: editing changes a copy only. "Save a copy" never overwrites the opened file.
- Word: unsaved edits are kept as a local draft and come back after a crash. Layr says when the file has changed, is missing or cannot be read since then.
- Word: "New Word document" creates an empty A4 document; "Save as" gives it a file.
- Word: export as PDF, one page per sheet on screen. Only web, mail and in-document links are kept.

## Interface and transitions

- Menus and colour palettes grow from the button that opened them (object bar, text editor palettes, font and character pickers, symbol picker, recent files, context menus) and shrink back on close.
- Segment switches and tabs glide; switches stretch their thumb toward the side they move to; icons crossfade; the search field expands; dialog scrims are stronger in dark themes.
- Hold to confirm for destructive flashcard actions (reset, delete): hold the button or the Space bar. With touch or reduced motion, tap twice.
- Buttons show progress for slow actions (OCR, image export, print, shrink, extract, images to PDF, dictation model) and pulse once after saving or copying.
- Skeleton placeholders for page previews, thumbnails and dialog tiles; slow opens show a progress bar.
- Targets in the toolbar and side panel are at least 24 px; the object bar and the settings menu are grouped.

## Accessibility

- High contrast (forced colors): pressed and selected states (including B/I/U buttons) are visible, colour swatches and tiles keep their focus ring, text editor palettes show their colours.
- Narrow windows and large UI zoom (300 to 400 %): the header controls wrap up to 860 px instead of hiding behind an invisible scrollbar.
- Five light accent colours and one dark accent were darkened to reach a text contrast of 4.5:1.
- Shortcuts for page overview, comparison view, notes, presentation mode, the text box editor and the find reset use the key position, so they also work on non-Latin keyboard layouts.
- Transitions follow "reduce motion" (the new hold and pulse feedback has a variant without motion).

## Performance

- Page canvases exist only for pages near the viewport, and their size is capped (side 16384 px, area 64 Mpx; the page box keeps its exact size).
- In a test with `build/bench-render.mjs` (one Linux machine without a GPU, 200-page PDF), opening used far less canvas memory, and the first page and zooming were faster. Scrolling and redrawing showed no gain. This is not a promise for other machines.

## Fixes

- Releases: `ensure-draft` sets the target branch when it reuses a draft (before, a draft could end up on the wrong tag).
- Closing a window while the renderer does not answer counts as "unsaved" instead of "unchanged".
- Crop at the maximum is no longer lost when saving (a floating point rounding error dropped it).
- Keeping objects on the page after page operations no longer skips text boxes in a multi-selection; a table that loses a row no longer ends below the page edge.
- Cancelling OCR no longer locks the dialog, and OCR workers are released.
- Flashcards: reset and delete now ask for confirmation (hold to confirm).
- Data calculator: thousands separators in amount fields are read as such (`1.024` in German, `1,024` in English), so printed numbers can be typed back.
- Data calculator: a unit suffix in the amount field (for example `9 TiB`) is accepted and wins over the unit list; the result shows an input row, and PB/PiB rows for large values.
- Data calculator: the exact suffixes `Mb`, `Gb`, `Tb`, `kb` and `Kb` are read as bits; `MB`, `kB`, `mb` and `gb` stay bytes.
- Calculator: numbers in exponent form no longer carry trailing zeros.
- Model and dictionary downloads stop with a message after 30 seconds without data.
- Closing a tab, a window or the app and discarding the changes also removes their local recovery copies, so discarded annotations do not come back the next time the file is opened.
- The comparison view and the "Compare PDFs" dialog close when you switch tabs (e.g. Ctrl+Tab) or another file opens in a new tab instead of staying over the other document.
- Side by side: after choosing a file that cannot be read, "Swap" still opens the file that is shown.
- Side by side: no stray blank page any more when the content of the right column changes while it is still loading.
- Annotations that come back from local recovery into a PDF that does not contain them are now shown as unsaved and asked about when closing. Autosave writes them only after you change something yourself, and undo removes them.
- Linux: on Wayland desktops Layr now starts through X11 (XWayland) as intended. Before, the setting came too late, so on some Wayland sessions the app did not open at all. Set `LAYR_WAYLAND=1` to run native Wayland. The .deb and AppImage launchers pass the flag.
- Large dialogs and panels (New sheet, Diagram, Signature, Calculators, Card dialog, Images to PDF, Rack, Dictation setup and others) now fit small windows and screens: the card scrolls inside the window and its button row stays visible.
- The notes panel keeps a usable text area.
- Pages that were removed, redacted, extracted or deleted no longer stay inside the saved file when another page linked to them (redaction, delete page, split/extract, images to PDF).
- Annotations that only partly overlap a redaction area are removed too.
- Password-protected PDFs written with AES-256 by earlier versions could fail to open in other programs in about 2 percent of cases. The hash rule is corrected; older files still open in Layr.
- After redaction, the old recovery data and unused image copies are removed from local storage.
- Running text recognition twice on one page no longer garbles the text layer.
- "Save as" asks before overwriting a file (also when .pdf is appended) and refuses to overwrite the file of another open tab.
- The ER symbol "multi-valued attribute" and 49 other symbols no longer break drawing or saving when dragged or resized very small.
- A tool key or right click during a move/resize drag no longer leaves the document marked as saved.
- Recovery no longer restores unsaved changes into the original file after a Save As.
- Stronger file fingerprint for the recovery store: files with the same name and size but different content no longer share annotations.
- Split-out dialog: the warning about removed annotations now names the button "Open, remove annotations"; "Save" leaves the file unchanged.
- The tab and the file name field follow a Save As.
- Groups stay reachable when dragged, pasted, nudged or rotated.
- The object bar avoids covering other objects.
- The page selector survives opening the preview.
- The text colour palette closes on a click outside.
- Handles flip when dragged past the opposite corner.
- Linux: window icon.
- Forced-colors mode: text no longer appears twice.
- Undo of the <=> symbol.

## Changes of behaviour

- Calculator and subnet dialogs: Enter no longer places the table on the sheet. Use the button or Ctrl+Enter.

## Note for the AppImage

- Where the system does not let normal programs create user namespaces (for example Ubuntu 23.10 and newer with the default AppArmor settings), the AppImage starts Layr with `--no-sandbox`, that is without Chromium's sandbox. Use the `.deb` package there if you want the sandbox.

## Known limits

- A tab cannot be dragged back into another window; open the file there after closing the other window. Undo history (also of a Markdown tab), zoom and scroll position do not move along.
- Gantt: no weekends or holidays (periods are equal), only end-to-start dependencies with optional lag, no automatic rotation on portrait pages (a hint is shown), at most 60 tasks.
- Markdown: images are not loaded (a placeholder with the alt text is shown), UTF-8 only up to 10 MB, files do not appear in "Recently opened".
- Word: no autosave into a file; editing covers text, bold, italic, underline and lists; no Layr drawing tools on the pages; files do not appear in "Recently opened". Pages and the exported PDF can differ from what Word shows.
- Word recovery: the draft is written after a short pause, so the last few seconds can be lost; very large documents are not covered (Layr says so).
- Notes of Markdown and Word files are tied to the file's path: a file renamed or moved outside Layr starts without them.
- Gantt and network plan data is kept inside the saved PDF; older Layr versions show the objects but cannot edit them again.
- Layr files that were already saved once still do not restore unsaved changes after a crash.
- Bookmarks and page labels are still dropped by page operations; signed PDFs lose their signature when saved; undo keeps 10 page operations.

# Earlier: Layr 3.10.0

Release notes for version 3.10.0.

## Highlights

- Templates and symbols are placed by clicking on the sheet; templates are groups that move and scale as a whole.
- Select tool: group/ungroup, align and distribute, smart guides, object mini bar, z-order, Tab through objects.
- Bold, italic, underline and highlight for selected words only.
- Images: free stretch with the side handles, non-destructive crop.
- Page sidebar: add pages, drag to reorder, jump to a page by number.
- Merging PDFs keeps Layr objects editable.
- New symbol group "Storage & backup" (RAID, NAS, tape, backup server and more).
- Character autocorrect and a special character picker; new save status indicator.

## New

### Templates and symbols
- Click-to-place: choose a template, then click on the sheet (drag sizes it). A ghost preview follows the pointer; Esc or right-click cancels, Shift keeps it armed.
- Templates are groups (`gid`): a click selects the whole template, move, scale and copy keep it together. Alt+click or double-click selects one part.
- Include/extend buttons without a selected line arm the arrow tool with a dashed open-arrow preset and label.
- Symbol group "Storage & backup": RAID 0/1/5/6/10, NAS, backup server, tape, cloud backup, snapshot, replication, external disk, SAN switch.
- RAID symbols show the level as an editable label inside the symbol (double-click); the inner letters of the cylinders are editable too (field `ltr`, older versions ignore it), the strip below still edits the label.
- Notes: to-do rows wrap long text and grow with it (pure CSS, no scripted refit).
- Symbol group "Math & logic": ≥ ≤ ≠ ≈ ± × ÷ → ⇒ ∞ √ ∑.

### Select tool
- Shift/Ctrl/Cmd+click toggles a selection, also in the drawing tools (no drawing happens on a click without movement); a whole group is added or removed together. A label at the selection shows "N Objekte gewählt" (also announced to screen readers).
- Alt+click cycles through overlapping objects (select tool).
- Line and arrow tools move existing lines (Alt draws a new one); include/extend buttons show a pressed state while armed.
- Line length (mm) and angle fields (0° = right, counter-clockwise) in the panel; locked for docked lines.
- Crop button in the object bar (single image).
- Right sidebar: Textformat on top, fill next to the colour, paint-bucket icon for the text background.
- Header menus (File, View, Settings) are restructured into sections.
- Ctrl+G groups the selection (`gg`), Ctrl+Shift+G ungroups; also in the context menu.
- Align and distribute treat templates and user groups as one unit.
- Smart guides while moving and while resizing corners, with snapping to the 36 pt page margins; Alt switches them off briefly.
- Smart guides now also care about spacing (like PowerPoint): when a moved object would make two gaps in a row or column equal it snaps to the equal gap, and red dimension lines with the gap in mm show the distances to the neighbours and between the neighbours (same switch, Alt switches them off; only the 12 nearest objects count). Distribute shows the common gap ('Abstände gleich: 12,4 mm'); the sidebar Selection section has a new 'Abstand (mm)' field with horizontal/vertical buttons that sets an exact gap between the selected objects (first one stays, one undo step).
- Object mini bar above the selection: duplicate, delete, lock, colour, order, align. F6 moves focus to it, Esc leaves.
- Alt on a corner handle resizes from the centre.
- Z-order: Ctrl+] / Ctrl+[ one step, Ctrl+Shift+] / Ctrl+Shift+[ to front/back; layout-independent alternatives Ctrl+Shift+Up/Down and Ctrl+Alt+Shift+Up/Down. Groups move as a block.
- Tab / Shift+Tab step through the objects of the page (reading order, groups as one stop, announced to screen readers); Esc leaves.

### Text
- Partial formatting: bold, italic, underline and highlight for the selected characters (`sty` runs), with a mixed state in the toggles; undo/redo restores it.
- Sidebar text section: bold, italic, underline and background toggles that show their state, can be switched off and apply to the selection. New text boxes inherit italic and background.
- Character autocorrect: `->` to arrow, `<-`, `<->`, `=>`, `--` to en dash, `...`, (c), (r), (tm), `+-`, `!=`, `<=`, `>=`. Backspace or Ctrl+Z right after undoes it. Only at word boundaries; not in options, operators, URLs and enumerations.
- Special character picker: Ctrl+Shift+K or the quick bar button (remappable in the shortcut list).
- Table rows grow downward when a cell text needs more lines; the table stays inside the page.
- Ruler rotates around its centre; angle field in the panel; Shift snaps to 15 degrees.

### Images
- Side handles stretch one dimension (free, non-proportional); double-click on a handle resets the aspect ratio.
- Crop mode (button, double-click, Shift+C) with non-destructive crop fractions; Tab selects the edge, arrows move it (Shift: 10 pt); the size is shown in mm.

### Pages and navigation
- Page sidebar: add pages with + and with insert strips between thumbnails, drag to reorder, lazy thumbnails.
- Page selector "Seite 3 / 12": type a number and press Enter. Floating, in the preview, or off. Ctrl+Alt+G focuses it.
- The floating page selector works in every tool, sits at the bottom left by default, and its position (left, center, right) is a Design option.
- Merge keeps Layr objects editable (embedded originals are used), joins notes and to-dos, and keeps filled form values.

### Settings and design
- Save status indicator next to the file name: icon or text variant; unsaved is red; error state.
- Sidebar tips: a floating hint beside the panel while a control is focused or hovered.
- Numbers in the interface (page, zoom, value labels, counters) use the interface font with tabular figures; code, keys and tables keep the mono font.
- Settings > Customize symbols: choose which symbol groups and single symbols the palette shows (all shown by default, "Show all" restores). Symbols already placed in files are never affected.
- Transparent Layr icon for the window, taskbar and exe, with hand-tuned 16 and 24 px variants. The installer and the Store keep the black tile.

### Accessibility
- Live-region announcements for selection count, Tab stops, crop edges and armed templates.
- Pressed state on armed template tiles; all new switches are keyboard accessible and work in light, dark and forced-colors.

## Fixes

- Sheet no longer shifts sideways while typing (scrollbar gutter reserved).
- Lost pointer events (window focus, tablet) no longer leave stale drags or missing ink layers.
- Long notes and to-dos are no longer cut off when read back from the PDF (notes up to 5 million characters; 5000 to-dos like in 3.9.0, each up to 20000 characters).
- Merge: text boxes and other Layr objects stay editable; falls back to the saved pages when the embedded original cannot be loaded or has a different page count.
- Tables grow with their content instead of clipping, and refit after font size and column changes.
- Local recovery key includes a content fingerprint, so two different files with the same name and size cannot restore each other's annotations. Old data is adopted and the old key is removed.
- Armed template and include preset are cancelled on tab open/switch/close and ignore Esc while a dialog or draft is open.

## Settings added

| Setting (de) | Default | Where |
|---|---|---|
| Objektleiste am gewählten Objekt | on | Settings menu |
| Tab wechselt zwischen Objekten | on | Settings menu |
| Autokorrektur für Zeichen (→, –, …) | on (Zeichen ersetzen) | Schreiben & Rechtschreibung |
| Speicheranzeige (Symbol / Text) | Symbol | Design |
| Seitenwahl (Unten schwebend / In der Seitenvorschau / Aus) | Unten schwebend | Design |
| Position der Seitenwahl (Links / Mitte / Rechts) | Links | Design |
| Tipps in der Seitenleiste | on | Design |

## Changes of behaviour

- Templates are placed by clicking on the sheet, not in the page centre; this is always on (no switch).
- Tab cycles through the objects of the page; Esc returns to normal Tab navigation.
- The page-move arrows at the thumbnails are gone (drag, Alt+Up/Down or the context menu still work).
- Text-box background and italic are stored per run when set for selected words only.
- Interface numbers use a new font (IBM Plex Sans, tabular figures).
- The save status indicator looks different (icon by default, red when unsaved).
- Autocorrect replaces typed character sequences; undo with Backspace or Ctrl+Z.
- Clicking a template part selects the whole template (Alt+click: one part); always on.
- Images always have side handles; tables always grow with their text.
- Header menus File, View and Settings are grouped under section headings, capped in height (they scroll) and every entry has its own icon.
- Removed from the drafts: the topology templates and the "editable topology nodes" setting (the topology tiles place the old single symbols again).
- Guides (existing switch, default on) now also work while resizing corners and snap to the 36 pt margins; the switch is now also in the Settings menu.
- Night mode now switches the whole design to Dark; picking Light or System turns it off. An old Night setting is migrated (the previous mode is remembered).

## Known limits

- Equal-gap guides treat members of groups as single objects only when selected as groups; rotated objects use their unrotated box.
- RAID symbols cannot be rotated, so the double-click zones (letters above, label strip below) do not account for rotation.
- Rotated text gets axis-aligned highlight boxes.
- Text background is not drawn for stacked text; stacked text does not use the per-word runs.
- Special characters such as arrows and maths symbols come from a fallback system font if the chosen font lacks them.
- Cropping only hides the rest of an image; the whole image stays in the saved file (use Redact to remove content for good).
- Bookmarks (outlines) are lost when pages are rebuilt or reordered (pdf-lib has no API for them); Layr warns once per move when the document has some.
- The text layer is not available in split view and presentation mode.
- Alt+click / Alt+drag may be taken by the window manager on some Linux desktops (KDE, Xfce); the same actions are available without Alt where possible.
- Under Wayland/GNOME the window icon comes from the .desktop file and stays black.
- New symbols (groups "Storage & backup" and "Math & logic") are unknown to older versions: they are not shown there and are removed when the file is saved again in an older version.
- Older versions keep at most 5000 to-dos.
- Undo keeps the last 10 page operations (insert, delete, move, rotate pages); older steps, including object steps before them, are dropped.
- Crash recovery does not restore unsaved changes of a file that Layr has already saved once (saved files embed their annotations); plain PDFs are restored as before.
- Merging password-protected PDFs is refused with a message; unlock them first.
- Notes above 5 million characters and a single to-do above 20,000 characters are cut when the file is saved and reopened; text boxes are limited to 1 million characters.
- Arrow keys and Backspace step through code points: complex emoji sequences (joined with ZWJ) can still be split.
- Local recovery data from 3.9.0 has no content fingerprint: if two files with the same name and size were edited unsaved, the file opened first takes it over.
- Ctrl+Alt+Shift+Up/Down may be taken by the window manager on some Linux desktops.

## Also since 3.9.0: notes for users of older versions

- Files saved by 3.10 open in older versions, but new fields are ignored there:
  - Partial formatting (`sty`): the whole box is shown without per-word style; editing such a box in an older version can leave formatting at outdated positions.
  - Crop (`crop`): the crop is ignored and the full image is squeezed into the cropped box (distorted).
  - User groups (`gg`): ignored but kept. A part duplicated in an older version keeps its group id, so in 3.10 original and copy form one group; use Alt+click to select a single part.
- Old documents open unchanged in 3.10. Local recovery data from 3.9.0 is adopted on first access.
- Flathub is not pursued; the Flatpak files point at v3.9.0.

# Earlier: Layr 3.9.0

Release notes for version 3.9.0.

### Fixes

- Text selection: the text layer has an `endOfContent` element kept behind the selection anchor, so dragging across pages no longer selects the whole next page.
- The toolbox "More" button no longer looks permanently active; its `aria-expanded` state is reset when the menu closes or another menu opens.
- Floating toolbar: left placement now works.
- Quick bar: buttons missing from an older saved design are inserted at their default position instead of after Delete.
- Double-click on a device box or its caption edits the device instead of a docked line crossing it (limited to docked lines).
- Dark symbols stay visible in forced-colors mode.
- Symbol tile images shrink with narrow tiles.
- Test suite: smoke test flake fixed (isolated profile, stale `dense.pdf` objects), geometric check for dense-page drag selection, toolbar position checks.
- Sheet colour "Night" is no longer inverted twice when the "Night mode for pages" switch is on.

### New

- Text selection bar: appears on selected PDF text with Copy and Highlight; one click on a colour swatch (or confirming a custom colour) highlights the selection at once in that colour, and the Highlight button reuses the last colour.
- Text quick bar: italic (Ctrl+I) and text background colour.
- Fixed toolbar is centred over the sheet from 1200 px window width; density Large applies from 1360 px (below that the old layout is kept).

### Design

- Symbol tiles: one label, uniform 72x48 size, no baked-in label in the image.
- Table tile appears only under Shapes, as a 32 px icon in the symbol style.

### Known limits

- Rotated text gets axis-aligned highlight boxes.
- Text background is not drawn for stacked text.
- Special characters such as arrows and maths symbols come from a fallback system font if the chosen font lacks them.
- Bookmarks (outlines) are lost when pages are rebuilt (pdf-lib has no API for them).
- The text layer is not available in split view and presentation mode.
- With the "Night mode for pages" switch on, the sheet option "White" is shown dark (the switch inverts all pages). A clearer behaviour is planned.

# Earlier: Layr 3.8.8

Release notes for version 3.8.8.

### Fixes

- Dictation button did nothing while a text box was open: the editor was closed by the same click.
- Updates: a failing installer start (blocked or locked file) no longer crashes the app with an error dialog; failures are written to `update-log.txt`; downloads and update checks have timeouts; a page reload during a download no longer deletes it.
- Text boxes stay on the page when moved, resized or typed into; very long words without spaces are broken by characters instead of running off the page (also in table cells and notes).
- Table cell text: wraps and stays inside its row, can be copied (Ctrl+C on a table copies the cell text), the cell editor matches the drawn text and supports selecting with the mouse.
- Laser pointer: much cheaper drawing (no canvas blur) to stop stuttering on laptops.
- Page grid ("Seiten ordnen") with many pages: no more flicker or lost drag, auto-scroll at the edges, dropping outside the dialog ends the drag, Escape during a drag no longer risks deleting a page.
- Extracting pages with "remove from file" can no longer lose pages: the new tab is created and marked unsaved first, the source is shortened afterwards; scans and extracts are never replaced silently by the next opened file.
- Page changes (move, delete, rotate, insert) are serialized, tell you when they were not applied, and keep title, author and dates; whole-document undo steps are capped.
- Choosing colours on the text quick bar works when the text is long.
- Faster theme switch: transitions are only suspended when the theme really changes.
- Update install: while a download runs, a refused terminal install shows the download state instead of doing nothing.
- Update check: a stuck check ends after a timeout.
- Tab moves focus normally again; hiding all bars is now Ctrl+. (changeable in the shortcut list).
- Tab no longer hides the bars (use Ctrl+.). Ctrl+. also works on layouts where "." needs Shift (e.g. AZERTY).
- Page move without flicker.
- Dialog focus handling: Tab stays inside open dialogs (also from text fields); focus returns to the button that opened a dialog, also when it is closed directly.
- Flatpak detection: the Flatpak version, like the Store version, runs without its own update check.

### Removed

- The "clear page" button (it also removed locked objects).
- The measure tool (`G`, "Messen"). Measure lines already in a document stay as they are.
- The separate text select tool (`Y`). Its job is done by the select tool now.

### New

- Copy and paste annotation objects (text boxes, symbols, shapes, arrows) with Ctrl+C / Ctrl+V.
- Copy PDF text with the normal select tool: drag over PDF text (I-beam cursor), Ctrl+C copies; hold Alt to lasso over text; the separate text select tool (`Y`) is gone.
- Line labels: lines and arrows can carry a label (double click); one-click presets for `«include»` and `«extend»`.
- Arrows: several arrows on the same side of a shape are spread apart automatically; fixed anchor points (3 per side) on rectangular shapes.
- Lock objects (right click): a locked object keeps its position and size; optional setting to let clicks pass through locked objects so other symbols can be placed on top.
- Setting: keep or release the selection after placing a new object.
- Tables: handles on all four edges to resize only the outer row or column.
- Sidebar: move pages up and down with buttons or Alt+Up / Alt+Down; the moves are applied as one undo step.
- New UML symbols: node, artifact.
- Text rotation snaps to 15 degree steps (hold Alt for a free angle) and shows the angle while rotating; "Straighten" (double click on the handle or context menu) resets it.
- Outline docking points on all shapes: 12 per round or polygon shape, 3 per side on rectangles.
- Split view: columns line up (same scale and spacing).
- Text quick bar: choose and reorder the buttons and pick a look (Design settings).

- Stroke slider: the value label has a fixed width so the slider no longer jumps under the pointer; arrow keys change the slider value instead of moving the selected object.
- Page thumbnails are no longer clipped in narrow windows; table edges can be resized on every table; switches in dialogs keep their labels in narrow windows; invalid saved design values are reset to defaults.
- Security: Electron 44.9.3 (fixes a known certificate advisory); update and download test switches only work in unpackaged builds; the microphone permission check also verifies the page origin; reserved Windows file names are rejected; only the three newest local crash reports are kept.
- Microsoft Store preparation: a Store build mode switches the self-updater off (updates come through the Store); `docs/STORE.md`, `PRIVACY.md`, listing texts and an unsigned AppX workflow are included. The GitHub version is unchanged.

### Design

- Calmer light and dark themes, flat surfaces without glass, no gradients and no dot grid.
- Compact toolbar; bundled IBM Plex Sans interface font.
- New interface icons (Phosphor Icons, MIT) in toolbar, menus, dialogs and the text bar; the UML/IT symbols on the page are unchanged.
- Icons use the Phosphor bold weight for crisp lines on scaled Windows displays.
- Text quick bar shows the colour at the caret and has a size setting.
- Smaller default text quick bar.
- Sharper symbol tiles on scaled displays; the More button uses three plain dots.
- Buttons, segmented controls, selects and text fields use filled surfaces instead of 1 px outlines; checkboxes and sliders are drawn by the app. Edges stay sharp on scaled Windows displays.
- Redrawn pixel-grid icons for select, ellipse, split view and the More tools button; toolbar and header icons are snapped to whole pixels so lines stay crisp.

### Known limits

- Bar colour 'Accent' with light accent colours (orange, coral, gold, green) has reduced text contrast in some places; the default bar styles are fine.
- Bookmarks (outlines) are still lost when pages are rebuilt (pdf-lib has no API for them).
- Older Layr versions place an arrow end with a fixed anchor (`t1`, ...) at the centre of the shape.
- The text layer is not available in split view and presentation mode.

### Still planned before release

- Free lines and dividers in tables.
