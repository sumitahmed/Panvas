# Changelog

All notable Panvas changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [0.1.17] - Unreleased

### Changed (Pass 6A Architecture Cleanup)

- **Supabase Pro Auth, Deep-Link Protocol & Payment CSP Boundary (Pass 6B)**: Added optional `handleAuthCallback` delegation on `ProAccountExtension` (`AuthCallbackHandler.tsx`), lazy-loaded `panvas://auth/callback` Electron protocol & URL validation (`electron/ipc/auth-protocol.ts`), linked-Pro-only `applyLinkedProPaymentCsp` (`src/config/browserCsp.ts`) preserving strict zero-wildcard checked-in `index.html`, and added the Buy Me a Coffee supporter link in Landing Page footer metadata.

- **Clean Open-Core / Panvas Pro Boundary (`proExtensionRegistry`)**: Isolated proprietary Pro extensions (Panvas AI, 52 Pro Covers, OneNote WASM Importer, Word `.docx` Studio, PowerPoint `.pptx` Studio, PDF-to-Editable-Notebook Converter, Flashcards SM-2 Studio, and Lecture Video Player & PiP) behind `src/lib/proExtensionRegistry.ts` and `src/services/backup/backupExtensions.ts` with zero reverse imports in Core (`0` `.wasm` / Pro assets in OSS-only builds) and extracted the Free `PdfImportHost` handler so core PDF reading, annotations, page editing, and import remain 100% standalone.
- **Lazy Electron `safeStorage` IPC (`secureStore`)**: Added a dedicated `electron/ipc/secure-store.ts` module loaded lazily on demand from `electron/main.ts` for encrypted local credential/lease storage without bloating main-process startup chunks.

### Added

- **True Split-Screen Study Mode**: Polymorphic `SplitSecondaryPane` supporting independent zoom, scroll, orientation toggle (`vertical` / `horizontal`), pane swapping, and document picking across Notebook Pages, multi-page PDFs, Word Docs (`.docx`), Slide Decks (`.pptx`), and Lecture Videos, paired with zero-thrash `requestAnimationFrame` + CSS-variable divider resizing, double-click 50/50 reset, keyboard `aria-valuenow` slider controls, responsive tablet/phone layout adaptation, `Open in Split View` context menu actions, and an always-visible `Exit Fullscreen` / `Return to Split` pill (`Esc` + `fullscreenchange` synced) that cleanly restores prior Split View state.
- **Spaced-Repetition Flashcards (SM-2)**: Isolated `panvas-flashcards` Dexie persistence with full deck/card CRUD, SM-2 scheduling (`Again` / `Hard` / `Good` / `Easy` with `1.3` ease floor and live interval previews), Library `Flashcards` view with due-today counter badge, tactile 3D flip-card study mode (`Space` / `1–4` / `Esc`, `prefers-reduced-motion` crossfade fallback, and source-page jump), global `QuickAddFlashcardModal` (`panvas:create-flashcard`), programmatic batch deck creation event bridge (`panvas:batch-create-flashcards`), and contextual text-selection `Add Flashcard` action in `NotebookFloatingToolbar`.
- **Distinct Sidebar PDF Badges**: Updated `WorkspaceTree` PDF rows with a rose-tinted document icon and compact `PDF` pill badge matching existing `DOCX` and `PPTX` tree styling across Light, Dark, and Ink themes.
- **Lecture Video Player & Floating PiP**: Isolated `panvas-videos` storage with ref-counted Object URL lifecycle, local `.mp4`/`.webm` playback with native Picture-in-Picture (`requestPictureInPicture`), sanitized privacy-enhanced `youtube-nocookie.com` embeds (all 5 YouTube URL formats + `t=`/`start=` support) with draggable Floating Mini-Player PiP, `0.5×–2.5×` speed, `-10s/+10s` seek, debounced resume persistence, isolated `timeupdate` ticks, clickable `[MM:SS]` timestamp bookmarks (`Copy & Insert into Note`), Library `Videos` view, and metadata-only Workspace Backups (zero binary video blobs in JSON).
- **Nested Notebooks & Sub-Sections**: Recursive hierarchical nesting for Notebooks (Project -> Sub-Notebook) and Sections (Section -> Sub-Section) up to 6 levels deep with cycle prevention, clamped sidebar indentation, full collapsible ancestor breadcrumbs (`…` popover), recursive Trash suppression and restore with orphan root promotion, Electron-safe sidecar link persistence (`panvas-hierarchy-links`), and Library root projection with nested count badges and drill-down.
- **Native OneNote Import (`.one`, `.onetoc2`, `.onepkg`)**: Offline Rust/WASM (`onenote_parser` MPL-2.0) parser bridge with binary magic/encrypted file sniffing, lazy modal UI with live cancelable progress (defaulting to Keep Original ink colors with Auto-Contrast and Recolor options), nested Section Group -> Sub-Section mapping, unified 96-DPI coordinate alignment across outlines/images/ink (`layout_max_width`/`layout_max_height` display sizing + outline vertical flow without shrink-fitting), native OneNote page size/background/ruling persistence via per-page overrides, native editable TipTap outlines, repository-stored images, and `1/6` width / `1/0.4` opacity highlighter-calibrated ink strokes.
- **Native Word (`.docx`) & PowerPoint (`.pptx`) Studio**: Lazy `fflate`-powered pure-TS OOXML codecs supporting resilient `.docx` import (recursively unwrapping `w:sdt`, `w:ins`, `mc:AlternateContent`, `w:txbxContent`, VML/DrawingML images, case-insensitive archive parts, and `w:sectPr`/`w:background` page setup), isolated `panvas-docs` & `panvas-slides` persistence with optional `(notebookId, sectionId)` placement inside Sections (draggable `DOCX`/`PPTX` sidebar tree rows, Move-to-Section/Standalone, cascade cleanup, and Workspace Backup ID remapping), a dedicated lazy `/app/docs/:docId` Word Document Studio (crisp native `#FFFFFF` sheet canvas honoring page dimensions/margins independently of dark/e-ink shell themes, rich formatting/tables/images, Page Setup popover, SVG ink annotations, Print, and `.docx` export), `/app/slides/:deckId` Slide Studio, accurate TopBar breadcrumbs on Office studio routes, notebook `"Export Page to Word (.docx)"`, and `Import PDF (.pdf)` directly from Library `+ New`, Sidebar `+ New item`, and Notebook/Section context menus.
- **PDF Page Editing & Organize Pages**: Permanently reorder (drag-and-drop and Move Up/Down), rotate `90° CW/CCW`, insert blank pages, insert pages from another PDF, duplicate, and delete pages (with last-page protection) directly in the PDF thumbnail sidebar and Organize Pages grid modal, atomically remapping Panvas annotations, bookmarks, search index cache, and Page-1 cover thumbnails with 1-step session Undo.
- **Convert PDF to Editable Panvas Notebook**: Convert PDFs (including OneNote/GoodNotes vector handwriting exports) into native editable Panvas notebook pages with editable/recolorable/erasable `Stroke` objects (both stroked Bezier paths and filled pressure-ink ribbons), grouped editable text boxes, embedded images, Smart Ink Recolor with WCAG auto-contrast, existing annotation preservation, scanned-PDF background fallback, and live cancelable progress from both the PDF reader and Library.
- **Interactive PDF TOC Outlines & Safe Hyperlinks**: Collapsible nested document outline tree with resolved 1-based page numbers, active-section highlight, smooth page jump, and calm empty state, plus clickable internal destination and external (`https:`, `http:`, `mailto:`) link overlays active in Read and Hand modes without intercepting Edit-mode stylus or pen ink.
- **Built-In Focus / Pomodoro Timer**: Isolated TopBar timer control with Pomodoro (`25/5`), Deep Study (`50/10`), and uncapped Custom minute presets (`HH:MM:SS` formatting above 60m), active Focus/Break phase highlights, subject tagging with automatic session logging, Start/Pause/Reset/Skip controls, 3 Web Audio completion sounds (`Warm Bell`, `Soft Chord`, `Gentle Chime`), lazy-loaded popover, and `localStorage` persistence.
- **Local-First Study & Stats Dashboard, Daily Subject Goals & Study Reminders**: Dedicated Library `Study & Stats` view backed by an isolated Dexie database with Workspace Backup compatibility, offering Weekly/Monthly/Yearly Focus vs. Break SVG analytics, best weekday and peak time-of-day productivity patterns, a 52-week consistency heatmap, per-subject daily study goals with remaining-time tracking and 1-click Focus launch, and a study To-Do list with drawing-idle-gated reminders.
- **Active Recall Tape**: Backward-compatible notebook masking tape tool with 4 stationery swatches, single-tap reveal/mask toggles, bulk Hide All / Reveal All controls, 1-step Undo/Redo, and PNG snapshot compositing.
- **3D Bookshelf, Cover Engine & Custom Templates**: Bookshelf library view with 10 procedural Canvas 2D Classic notebook covers, custom image upload, extensible Cover Pack registry, editable templates (Notes, Cornell, Weekly Planner), and custom user-saved page templates.
- **OneNote-Style PNG Copy & Opt-In Handwriting Tidy**: `Ctrl+C` / `Cmd+C` renders clean transparent high-DPI PNG selection snapshots to the system clipboard alongside vector JSON, plus an opt-in handwriting tidy normalization toggle.

### Changed

- **Responsive Toolbars & Edit+Hand Defaults**: Unified Lucide writing tool icons, preserved primary/secondary toolbar chronology across Desktop, Tablet, and Phone docks, and defaulted document view modes to Edit + Hand for immediate panning without accidental ink marks.
- **Calm Docked PDF Reader & Lazy Cover Thumbnails**: Non-overlapping docked PDF footer bar, smooth GPU-composited thumbnail drawer, and bounded Page-1 PDF cover thumbnails with strict concurrency and LRU eviction.

## [0.1.16] - 2026-11-22

### Added

- Offline Handwriting-to-Math recognition powered by local TexTeller3-ONNX executed in an isolated Electron utilityProcess (mathOcrWorker.mjs), featuring KaTeX live preview, 5 symbol category insertion tabs (Basic, Calculus, Linear Algebra, Greek, Logic/Sets), structure-aware multi-line segmentation with integral limit attachment and orphan merging, and graceful offline fallback.
- Multi-line Handwriting-to-Text conversion featuring reading-order stroke sorting, scrollable editable review bottom bar, in-place text block placement across layouts, and single-step undo/redo.
- 11 expanded note-taking shapes in the tool palette and draw-and-hold-to-snap recognition: straight line, single arrow, double arrow, rectangle, square, rounded rectangle, ellipse/circle, triangle, diamond (rhombus), 5-point star, pentagon, and hexagon, with zero false snaps on cursive handwriting.
- Hole-punched 1x overview backdrop canvas beneath the 2D high-DPI viewport window, eliminating blank canvas flashes during rapid zoom-outs from 800%.
- Scalable asynchronous ImageAssetCache with multi-tier mipmaps (MipTier.FULL, MipTier.HALF, MipTier.THUMB) and asynchronous ImageBitmap decoding, preventing main-thread UI jank on image-dense pages.
- Dirty-epoch tracking (markCloudSyncWorkspaceDirty) enabling O(1) skipping of unchanged workspaces during background cloud synchronization cycles.

### Fixed

- Background Cloud Sync execution lag: hard-suspended cloud sync operations during active pen/drawing contact (+2.5 s cooldown) and viewport scrolling/zooming (+1 s cooldown), with 3 ms cooperative time-slicing and read-only entity stat checks to preserve 60-120 FPS interaction.
- Lasso selection visuals and translation afterimages (Bug 1): unified selection boundary rendering, correct stroke translation during drag, and zero ghosting.
- Scribble recognition and erase gestures (Bug 2): normalized frequency and amplitude detection across zoom levels, preventing accidental stroke erasure during handwriting.
- Shape hold-to-snap recognition (Bug 3): eliminated false snaps on cursive loops and handwriting strokes.
- Highlighter and eraser layer compositing (Bug 4): corrected DPR scaling, accurate capsule hit-testing, and proper blend mode ordering.
- Zoom instability and Research Space panning jumps (Bug 5): stabilized coordinate mapping and scroll boundaries across high zoom levels.
- Image rendering ink-layer priority and single-representation ghosting: pasted and imported images remain reliably below ink strokes, and preview dragging does not duplicate image instances.
- Document layout multi-sheet Apply: clicking Apply in Convert to Text or Convert to Math now places text/math in-place across multi-sheet documents (Sheet 2..N) without vanishing or snapping to Sheet 1.
- Dark paper contrast: mapped high-contrast text and KaTeX font rendering (#dce3eb) for readability on dark backgrounds in Document and Freeform modes.
- Removed persistent idle blue outline box around applied Text and Math objects in both Document and Freeform layouts.
- Electron custom titlebar window dragging behavior.
- Paper color switch redraw: immediately invalidates and repaints rendered surfaces upon background color changes.

### Performance

- Reduced Electron idle and active RAM consumption by lazily loading fonts on demand, rendering lightweight static previews for idle text and math blocks, and eliminating React re-renders during active pen strokes.
- 800% zoom rendering delivering 1.000x native sharpness with bounded 2D viewport windowing.
- Multi-page virtualization and LRU canvas surface eviction for smooth 60 FPS scrolling on large notebooks.
- Capped ONNX Runtime CPU threads (intraOpNumThreads <= 4, interOpNumThreads = 1) in mathOcrWorker and reduced worker idle termination timeout to 90 seconds.

## [0.1.15] - 2026-11-01

- Fixed Google Drive Cloud Sync conflict resolution: resolving a workspace conflict with "Use this device" or "Use Google Drive" now deterministically converges local and remote manifests, clearing review items and restoring the workspace to healthy synced state.
- Fixed dangling parent and asset relationship handling during remote workspace imports, ensuring orphaned rows cannot derail full-workspace sync cycles.
- Hardened Google Identity Services browser authentication diagnostics and reporting: clear, actionable user-facing messages distinguish between popup blockers, user cancellation, and network timeouts.
- Added structured local-development synchronization tracing (`syncTrace.ts`) with strict diagnostic contracts—emitting only sanitized stage names, operation codes, and anonymized workspace identifiers without exposing tokens or user payloads.
- Verified cross-platform local-first persistence integrity and deterministic multi-device reconciliation across web and Windows desktop runtimes.

## [0.1.14] - 2026-10-31

- Fixed image move ghosting: moving a pasted image now previews imperatively through the DOM overlay and commits on drop, leaving no stale copy at the original position.
- Fixed infinite pages to behave as one continuous, content-driven document: the page grows during the live stroke toward the content bottom plus a quarter-A4 trailing margin, with a viewport-following raster overhang window instead of repeated A4 sheets.
- Fixed page navigation while scrolling: the workspace tree now follows the visible page through fast and upward scrolls (passive activation commits against the store instead of a stale in-component reference).
- Fixed freeform lasso selection: the drawn polygon is the visible, movable boundary, dragging inside the region moves the selection, and a rectangular lasso is available as a toolbar option.
- Added text alignment controls (left/center/right/justify) to the text formatting strip.
- Raised maximum zoom from 400% to 800% with canvas backing-scale budgets intact, and added aspect-ratio-preserving corner resize for shapes and images.
- Smoothed the stylus cursor overlay by caching the container rect at most once per frame (removes per-event layout thrash at 120–240 Hz).
- Pasted images render above text and pasted notes no longer apply a backdrop blur.
- Fixed silent page drag-reorder no-ops on quick drags by computing drop position from event geometry.
- Made straight-line, scribble-erase, circle-select, and rough-shape gestures zoom-consistent via screen-scale normalization, and added bounded incremental checkpoints for out-of-order stylus sample recovery.

## [0.1.13] - 2026-10-29

- Fluid live handwriting: enabled immediate synchronous inking for solid pen strokes, eliminated synchronous style queries on pen down, and extended buffer retention across pauses to eliminate GC churn.
- Fixed intermittent frame drop and stroke jitter during active handwriting: introduced sub-millisecond memoized canonical JSON hashing with StrokePoint fast paths (from ~198ms to 0.03ms), eliminated spurious React re-renders on save cycles, deferred external state updates during active stylus contact, and added event-loop yielding in background cloud sync scans.
- Fixed Select tool geometry distortion and stretching during drag transforms on dense notebook pages.
- Fixed Cloud Sync "Use this device" conflict resolution failure, ensuring unresolved conflicts cleanly complete and review state dismisses.
- Maintained smooth dense multi-page scrolling and high-fidelity handwriting input across 60Hz and 120Hz displays.

## [0.1.12] - 2026-10-28

- Optimized Select tool and transform manipulation on dense notebook pages (2,000+ strokes), replacing per-frame geometry re-extrusion with GPU affine transforms on pre-compiled Path2D and backing-canvas damage caching (<1.8ms frames under 4× CPU throttling).
- Optimized vertical page-boundary scroll performance by bypassing scene serialization on unmutated pages and eliminating redundant canvas redraws in NotebookEngine.
- Added O(1) stroke lookup and cached AABB bounding-box spatial rejection for hit-testing, handles, and lasso loop selection.
- Unified Cloud Sync Status UI across StatusBar, SyncIndicator, and Settings to reflect Google Drive V2 status when legacy sync is disabled.
- Ensured Cloud Sync initialization and network connectivity event listeners run properly under the V2 feature gate.
- Resolved browser Google Drive sign-in issues by guaranteeing production Web Client ID fallback in web builds and CI.
- Safely captured and propagated Google Identity Services (GIS) token and popup diagnostics while redacting sensitive tokens.
- Persistent error presentation in Cloud Sync panel without leaking internal diagnostics or secrets.

## [0.1.11] - 2026-10-28

- Fixed text formatting and styling on Date and Mood template placeholder fields, supporting bold, italic, font styling, color, and undo/redo.
- Added persistent page bookmarks for notebook pages and PDF documents, with navigation indicators in the sidebar and thumbnail views.
- Added laser pointer duration (500ms–10,000ms) and inter-stroke trail connectivity controls.
- Restored authentic tool cursor designs (pen, pencil, highlighter, marker, eraser) for stylus/pen input with immediate tracking.
- Optimized multi-element selection transforms (translation, scaling, rotation) for smooth frame rendering on large stroke sets.
- Improved middle-mouse auto-scroll directional feedback and responsiveness.
- Patched production dependencies dompurify (3.4.17) and zod (4.6.7).

## [0.1.10] - 2026-10-28

- Fixed text formatting and styling on Date and Mood template placeholder fields, supporting bold, italic, font styling, color, and undo/redo.
- Added persistent page bookmarks for notebook pages and PDF documents, with navigation indicators in the sidebar and thumbnail views.
- Added laser pointer duration (500ms–10,000ms) and inter-stroke trail connectivity controls.
- Restored authentic tool cursor designs (pen, pencil, highlighter, marker, eraser) for stylus/pen input with immediate tracking.
- Optimized multi-element selection transforms (translation, scaling, rotation) for smooth frame rendering on large stroke sets.
- Improved middle-mouse auto-scroll directional feedback and responsiveness.

## [0.1.9] - 2026-10-17

- Fixed drawing and laser-pointer lag on populated notebook pages.
- Fixed mobile viewport jitter and zoom-related instability.
- Improved canvas rendering, navigation, and memory management.
- Reduced unnecessary redraws and improved interaction responsiveness.

## [0.1.8] - 2026-10-17

Documentation editor, notebook performance and release infrastructure updates.

### Added

- Technical document flow with automatic A4 continuation, math, tables, code controls and persistent text-highlighter gestures.
- Rolling six-color highlight palette, portable media backups and expanded Chromium/Electron regression coverage.
- Docker production/development web workflows, CI build/package checks and a manual future publication workflow.

### Fixed

- Formatting selection/background normalization and rich-document PDF rendering from the current stabilization work.
- Shared desktop media remains readable from previous roots after changing the storage folder; no relocation is performed.
- Settings counts/provider/version reporting, populated-page rendering costs and drawing serialization paths.
- Stale native output cleanup and package/bundle auditing, including imported Electron implementation chunks.
- Packaged desktop startup ignores inherited development-server URLs instead of redirecting to a development host.

### Known limitations

- Windows x64 binaries are unsigned. Live provider acceptance and isolated installer behavior are reported separately from automated checks. See [release notes](docs/RELEASE_NOTES_v0.1.8.md).

## [0.1.1] - 2026-09-16

Production hotfix restoring Ink mode aesthetic fidelity and adding compact navigation page and section management.

### Fixed

- **Ink Mode Visual Contrast**: Restored warm, slightly desaturated appearance (`#F7F4EB` / `247 244 235`) for Ink mode by resetting `:root` Light mode tokens back to neutral white (`#FFFFFF`). Ink mode now has its intended distinct warm-paper look while Light mode remains crisp white.
- **User Content Preservation**: Verified complete isolation of canvas handwriting strokes, highlighter lines, pen swatches, page templates (such as yellow legal pad and dark paper), PDF annotations, and images from UI theme variables.

### Added

- **Compact Navigation Management**: When the 3-column navigation panel is collapsed, the top breadcrumb dropdowns for sections and pages now provide full management capabilities:
  - Inline renaming with Enter to commit, Escape to cancel, and dedicated save/cancel buttons.
  - Context action menus (`...`) with Rename, Move Up, Move Down, and Delete actions.
  - Direct "+ Add Page" and "+ Add Section" actions in dropdown headers.
  - Real-time synchronization with workspace persistence without page reload, entity ID regeneration, or data loss.

## [0.1.0] - 2026-09-14

Initial public release of the local-first visual workspace.

### Added

- Workspace, folder, notebook, section, and page hierarchy.
- Vector notebook ink with pressure-aware input, smoothing, erasing, ruler tools, paper templates, layers, sticky notes, images, and voice notes.
- Rich-text editing and local search.
- PDF import, viewing, vector annotation, and annotated-PDF export.
- Excalidraw-powered visual canvases with Panvas content blocks.
- Trash and restore flows plus workspace backup export/import.
- Windows Electron distribution and a browser build backed by local storage.
- Electron filesystem persistence with queued atomic writes and recovery data.

### Changed

- v0.1.0 is the first public release. There are no earlier public release entries in this repository.

### Security

- Electron renderer isolation and validated preload/IPC boundaries are enabled in the current build.
- Release assets are accompanied by a SHA-256 manifest when published.

### Known limitations

- The Windows installer is unsigned and may trigger SmartScreen.
- Browser storage is subject to browser/device quotas and clearing policies.
- Handwriting recognition depends on a platform-native or browser-native provider; the experimental local neural fallback is disabled.
- Cloud Sync is release-gated and disabled by default.
- See [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) for the current list.
