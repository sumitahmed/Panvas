# Changelog

All notable Panvas changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [0.17.3] - 2026-12-31

### Added

- **Cross-Page & Cross-Document Clipboard for PDFs and Notebooks**: Added a shared element clipboard (`src/services/clipboard/sharedElementClipboard.ts`) with native Electron OS clipboard BGRA fingerprinting (`clipboard:getFingerprint`), allowing `Ctrl+C`, `Ctrl+X`, and `Ctrl+V` of strokes, pasted images, shapes, text boxes, and sticky notes across PDF pages and between PDF documents and Notebook pages without stale OS clipboard text shadowing internal copies.
- **Full Notes-Page Utilities Parity on PDFs**: Added `NotebookContextMenu` (Cut, Copy, Copy Selection as Image, Copy Page as Image, Paste, Duplicate, Delete, Select All, z-order controls), `HandwritingConversionBar` / `HandwritingConversionDialog`, `/sticky` note creation, persisted PDF `Ctrl+Z` / `Ctrl+Y` Undo/Redo, and `Ctrl+D` / `Ctrl+A` shortcuts directly on PDF pages.
- **Off-Renderer Disk Rollback Snapshots & Freeze Flight Recorder**: Added streaming disk-based rollback snapshots in Electron Main (`electron/services/diskRollbackSnapshotStore.ts`) via sender-checked `rollbackSnapshot:*` IPC and an IndexedDB v2 summary-separated web store (`rollbackSnapshotStore.ts`), plus redacted JSONL freeze diagnostics (`electron/services/freezeFlightRecorder.ts`, `src/services/diagnostics/freezeObserver.ts`).

### Fixed

- **Periodic Multi-Second Freezes & Multi-GB RAM Explosion**: Eliminated every-2-minute 20-second freezes and 4+ GB RAM spikes caused by `snapshots.getAll()` / `structuredClone` over full IndexedDB workspace blobs in Renderer; added a 30-minute per-workspace Upload-Only snapshot cooldown and 4-way concurrent Drive metadata batching; isolated foreground vs background lanes in `WriteQueue` with `UV_THREADPOOL_SIZE=12`, O(1) `pageIndexCache`, OneDrive lock-safe JSON reads, bounded streaming worker LRU (`16,000` cap, 30 min TTL), off-Main download SHA-256 hashing, and async `0o600` secure-store writes.
- **Dark-Mode PDF GPU Stalls & Canvas Memory**: Switched PDF brightness inspection to async 12x12 `createImageBitmap` downsampling, baked dark-mode PDF rendering off CSS filters in steady state, bounded `DrawingEngine.resize()` multi-band pixel budgets, added `WetInkSurface` 5-second idle release, moved cover rendering to fast tiled CPU `toBlob`, made ink/line floating toolbars event-driven, and fixed an unbound `ToolManager` shortcut crash on PDFs.
- **PDF & Notebook Image Crop UI/UX Overhaul**: Scroll-locked the crop overlay cleanly to the target image, hid the duplicate underlying image during crop, clamped controls inside the viewport, and added aspect presets (`Free`, `1:1`, `4:3`, `16:9`), live pixel dimensions readout, `Enter` apply, and single-step `Ctrl+Z` undo.
- **Stylus Scroll Buttons & Desktop 404 Recovery**: Added workspace wheel fallback (`src/lib/workspaceWheelFallback.ts`) plus `PageUp`/`PageDown` scrolling on PDFs so stylus barrel scroll buttons continue scrolling when the pointer rests over non-scrollable toolbars/chrome; redirected unmatched Desktop routes to `/app/library` and fixed web 404 dark-mode button styling and logo resolution.
- **Narrow / Half-Screen Responsive Layout & PDF Resize Crash**: Switched `TopBar` to a non-overlapping 3-track CSS Grid with compact narrow-width `SyncIndicator` and `FocusTimerControl` pills; fixed sub-`xl` CSS Grid placement that collapsed the Notebook `Page & view` drawer to `0 px` wide beneath its scrim; fixed an unconditional React hook crash (`#311`) in `PdfPageRenderer.tsx` when resizing across `1023 px`; positioned the narrow PDF overlay thumbnail sidebar out of flex flow so top-right `Page & view` controls stay reachable; and raised the narrow/mobile Web sidebar drawer above the mobile document header while confining the scrim below `TopBar`.
- **Web Cloud Sync & Google OAuth Resilience**: Fixed Google Identity Services script deadlock on failed/blocked loads with a 12 s timeout and dead-script cleanup, forwarded account `hint` on token refresh, added `https://accounts.google.com/gsi/style` to `style-src` CSP, improved Brave Shields and `popup_closed` error feedback across Cloud Sync and TopBar `Resume Sync`, and aligned Vite preview port (`3000`) with registered local OAuth origins.
- **Desktop & Web Nested Folder, Sub-Notebook & Sub-Section Sync Parity**: Persisted `parentNotebookId` and `parentSectionId` natively in Electron `.panvas/workspace.json` and IPC allowlists, added one-time automatic backfill from legacy Desktop `panvas-hierarchy-links` IndexedDB to disk for Cloud Sync, journaled folder/notebook/section/page/canvas moves, renames, and reorders for Cloud Sync, normalized `(userId ?? null)` in Web `workspaceDB.ts` folder queries, and hardened `WorkspaceTree` root folder/notebook/canvas filtering against missing or orphaned parent IDs.

## [0.17.2] - 2026-12-25

### Added

- **Off-Thread Desktop Cloud Sync Worker**: Moved Electron workspace scanning, SHA-256 hashing, and direct disk-to-Drive / Drive-to-disk binary asset transfers into an isolated `panvas-cloud-sync` Electron `utilityProcess` (`electron/services/cloudSyncWorker.mjs`, unpacked via `asarUnpack`), eliminating multi-MB payload copies over IPC into the Renderer heap while keeping Upload-Only and Two-Way background sync active.
- **Pasting Images & Text Directly Onto PDF Pages**: Wired `Ctrl+V` clipboard image and text paste onto PDF pages (`PdfWorkspace.tsx`, `clipboard:readImage` and `clipboard:readText` IPC with `requireTrustedSender`), reusing `ImageAssetCache` mipmaps with full select, move, resize, z-order, Undo/Redo, ink-over-image, reload persistence, `planPdfAnnotationRemap`, and annotated PDF export parity.
- **Editable Research Space Inputs, Exact-Section & PDF All-Pages Sync**: Made Research Space `TOP`, `RIGHT`, `BOTTOM`, `LEFT` and the `140 px` step/add amount directly editable numeric inputs, preserved `Apply to all pages in this section` scoped strictly to `page.sectionId === activeSectionId` for notebooks, and added PDF `Apply to all N pages` plus a persisted `Apply changes to all pages` live-sync toggle (`syncResearchSpaceAllPages`).
- **Editable Text Line & Paragraph Spacing**: Persisted per-object `lineHeight` and `paragraphSpacing` across `FloatingTextEditor`, `StaticTextPreview`, and PDF export, with quick presets (`1.0`, `1.15`, `1.3`, `1.5`, `1.8`), custom input, and a paragraph gap slider in the text formatting toolbar.
- **Fullscreen Focus Timer Pill & Home Settings Button**: Kept the Focus Timer accessible at top-left in Fullscreen mode (`AppShell.tsx`) with shared external timer state and `148 px` toolbar clearance so it never overlaps the PDF page counter or fullscreen controls, and restored a direct Settings icon button on the Home/Library screen.

### Fixed

- **Cold-Start Lag & Startup Auto-Sync Deferral**: Deferred automatic background Cloud Sync on cold boot (`18 s` startup window plus interactive idle gating while keeping manual Sync now immediate), staggered PDF sidebar thumbnail renders sequentially after initial active-page paint, and deferred non-essential startup preloads (Panvas AI extension, study reminder check, Discord RPC).
- **PDF & Image Stylus Lag and Pen/Select Tool Desync**: Eliminated per-stroke React re-renders, redundant `getDrawingData()` serialization, 22-page layout reflows, and hidden static canvas redraws in `PdfWorkspace.tsx`; GPU-isolated `.panvas-pdf-raster-canvas`; disabled `.textLayer` pointer-events while ink/eraser tools are active; cancelled transient gestures on tool switches in `InputManager.ts`; and synchronized active tool state across mounted PDF page engines.
- **Text Tool Visuals & 1-Click Chained Formatting**: Suppressed the default Chromium orange/gold `.ProseMirror:focus` outline, replaced the heavy text box border with a crisp `1px` editing border and subtle translucent backing, sanitized bloated inline styles on pasted HTML, and fixed 1-click chained formatting (Bold, Underline, Bullet List, Font Size, Spacing) without re-selecting text.
- **PDF Text Copy (`"Could not copy"`)**: Preserved PDF text selection on popover clicks, guarded `Ctrl+C` inside `.textLayer`, and added a sender-checked native Electron `clipboard:writeText` IPC fallback plus a web textarea copy fallback.
- **Stylus Press-and-Hold Popup Guard & Section-Only Background Scope**: Suppressed accidental Windows stylus press-and-hold context menus and false-positive `circleToSelect` triggers while inking, hid the floating ink selection pill when the context menu is open, and restricted batch background/page-format apply strictly to the current section (`page.sectionId === activeSectionId`).
- **Moving & Resizing Pasted Images on PDF Pages**: Allowed capture-phase pointer interception in `Select` mode when clicking annotation objects, freeform regions, or resize/rotate handles so `.panvas-pdf-text-layer` no longer blocks moving, resizing, or rotating pasted images (while preserving normal PDF text selection and copy outside annotations), centered pasted items against the PDF page source dimensions under non-zero Research Space margins, synchronized page coordinate transforms in `useLayoutEffect`, expanded rotation-handle hit padding, and cleared drag backing regions to prevent ghosting.
- **PDF Open Data-Loss Race, Mid-Writing Stalls & Pen/Eraser Switch Lag**: Fixed a race in `PdfWorkspace.tsx` where geometry-only batches could overwrite unloaded page descriptors and wipe existing strokes/images on PDF open; raised autosave (`1800 ms`) and lookahead pre-render (`2000 ms`) idle gates while updating autosave refs without full 22-page re-renders; avoided redundant `JSON.stringify` on Main in `notebook:saveDrawing` while retaining payload validation; kept background Cloud Sync preemptible during interaction, coalesced post-sync workspace projection refreshes, yielded cooperatively inside rollback snapshot capture, and extended worker idle TTL to `180 s`; removed unconditional full-page redraws on tool switches, deferred `warmSelectionBacking()`, batched `ToolManager` preset updates, held drawing activity during erasing, switched eraser sweeps to delta index updates, retained `spareWetInk` for `30 s`, and guarded straight-line hold-snap against late post-stall timer fires.
- **GitHub Issue #6 Export Stack Overflow & Stroke-Size Parity**: Replaced stack-bound spread/recursion patterns in PDF export and stroke drawing so heavy 10-page handwritten notebooks export cleanly without `RangeError: Maximum call stack size exceeded`, unified Pen and Lasso/Selection stroke size presets (`1.2`, `2.4`, `3.6`, `6.0` px with `0.1` px step), and set theme-matched Electron `BrowserWindow` `backgroundColor` to prevent startup white flashes.

## [0.17.1] - 2026-12-19

### Added

- **Customization Settings Hub (`Settings -> Customization`)**: Lazy-loaded settings section grouping Print Output Theme selection, Ink / Brown theme original-colour preservation, and per-device Cloud Sync controls (`Two-Way`, `Upload-Only`, `Download-Only`) with a **Restore Previous Sync Snapshot** list and inline confirmation.
- **Print Output Theme Modes**: Added `Follow current theme`, `Always Light (White)`, `Always Dark`, and `Always Ink` modes persisted in `localStorage` (`panvas-print-theme-mode`) and applied consistently across browser `@media print` (`html[data-print-theme]`), `beforeprint` handling, notebook PDF exports, and annotated PDF exports.
- **Ink / Brown Theme Original-Colour Preservation**: Added a toggle (`panvas-ink-preserve-colors`) that keeps the warm Ink workspace chrome while disabling `--content-filter` saturation toning on canvas ink, paper backgrounds, and Follow-theme prints.
- **Selected Ink Stroke Floating Toolbar & Context Menu Editing**: Added `FloatingInkSelectionToolbar` (8 curated colour swatches, custom colour picker, thickness presets `1.5`, `3`, `5`, `8`, and `0.5-16px` slider) anchored with viewport-clamped hysteresis next to selected strokes, plus Stroke Colour and Stroke Size presets (`Fine`, `Medium`, `Bold`, `Heavy`) inside `NotebookContextMenu`.
- **Custom Notebook Cover Spine Matching & Manual Picker**: Extended custom image covers with optional `spineColor` and `spineColorMode` (`'auto' | 'manual'`), strict Electron IPC hex/mode validation, pure pixel-buffer dominant spine colour extraction (`extractDominantSpineColorFromPixels`), WCAG-AA contrast-safe spine ink derivation, preset swatches, custom color input, and an **Auto from cover** reset control in `NotebookCoverPicker`.
- **Background Cloud Sync, Single-Pass Deduplication & Rollback Snapshots**: Added persistent `autoSync` and device-local `deviceSyncMode` (`two-way` / `upload-only` / `download-only`), `focus`/`visible`/`pageshow` and idle-gated `60 s` check triggers, `sessionStorage` session token continuity with `Resume Sync` CTAs, nested remote-apply guard, dirty-epoch single-pass deduplication, singleton browser digest caching, persisted clean workspace revisions, single end-of-cycle `catalog.json` writes with abort-safe baseline commits, and IndexedDB/Electron rollback snapshots (max 5).
- **Library Folder Management, Drag-and-Drop & Custom Template Deletion**: Added global right-click `RenameEntityModal`, folder context and 3-dot menus, safe move-to-root folder deletion confirmation, `Move to folder…` / `Remove from folder` actions (including docs, slides, and PDF owning-notebook resolution), Library drag-and-drop into folders and `All Files`, and custom template deletion in both Library and `CreateDialog` (without cluttering TopBar breadcrumbs or the 3D Bookshelf action bar).
- **Non-Blocking AI Context Snapshots & Streaming**: Added async `surfaceSnapshotAsync.ts` capture, lightweight `NotebookEngine.getDrawingSummary()`, and documented non-blocking streaming for linked builds while keeping the OSS Core build isolated.

### Fixed

- **Drawing Over Images & Ink Gesture Latency**: Promoted `WetInkSurface` and static `LayerCanvas` to isolated GPU compositor layers (`translateZ(0)`, `contain: 'strict'`), removed duplicate outer page shadow blur, routed highlighter (GPU `mixBlendMode: 'multiply'`), marker, pencil, and patterned pen through `WetInkSurface` instead of copying `liveSnapshotCanvas` or redrawing images on live strokes, bypassed `pencilSurface` for unclipped pencil strokes, only fell back to dirty-rect redraw when a shape on the same layer intersects, debounced overview repaints (`250 ms`), deferred mip-tier promotion redraws during drawing, decimated coarse-to-fine gesture recognition (`<= 128` pts), added monotonic zero-sort `inkSamples` fast path, removed the synchronous hold-snap backstop from `continueDrawing`, and kept Spacebar hand-pan selection intact while clearing on explicit Hand tool / non-edit switches.
- **General Main-Thread Stutters**: Converted root/overlay/view bare Zustand subscriptions (`useKeyboardShortcuts`, `App`, `Toast`, `ContextMenu`, `CreateDialog`, `TrashSection`, `LibraryWorkspace`, `CommandPalette`, `ReferencePagePane`, `NotebookSidebar`, `useAutosave`) to targeted selectors / `getState()`.
- **Double-Execution Undo Bug in Ink Colour Editing**: Updated `SelectionEngine.changeColor` to record already-applied mutations via `historyManager.pushExecuted(...)` and added atomic batch preview/commit helpers (`beginStrokeStyleBatch`, `previewSelectedStrokeColor`, `previewSelectedStrokeThickness`, `commitStrokeStyleBatch`) so slider drags repaint live and undo in a single `Ctrl+Z` step.
- **Intermittent Multi-GB RAM Spikes & Brief Freezes**: Eliminated memory spikes and main-thread stalls across repeated image pastes, undo history, off-screen canvases, floating controls, and Upload-Only Cloud Sync.
- **Unified Z-Order Layering for Pasted Images & Sticky Notes**: Implemented unified z-order stacking so newly pasted screenshots and sticky notes land cleanly on top and persist across reloads, Undo/Redo, exports, and snapshots while keeping ink visible above images.
- **Context Menu Image Copy & Layering Actions**: Fixed right-click context menu actions (`Copy Selection as Image`, `Copy Page as Image` with native Electron clipboard PNG support, and `Bring to Front` / `Bring Forward` / `Send Backward` / `Send to Back` plus keyboard shortcuts) across images, sticky notes, shapes, and strokes.

## [0.1.17] - 2026-12-03

### Added

- **Direct PDF Content Editor (Free MIT Core)**: Interactive page-level PDF editing powered by `pdf-lib` and `pdfjs-dist` (`src/components/pdf/studio/`): edit existing detected text lines (font family, size, style, color, paper-matched mask, or delete), add new text annotations, insert/move/replace/delete images (with automatic WebP-to-PNG conversion), draw or upload handwritten signatures, apply reversible whiteouts or irreversible 200 DPI raster redactions that strip underlying text and vector streams, fill interactive AcroForm fields (with optional flattening), Undo/Redo staged edits, and save over the active PDF, save as a new workspace PDF, or download.
- **Offline PDF Studio Suite (Free MIT Core)**: Lazy-loaded offline PDF toolkit accessible from both the PDF reader footer and the Library header: merge PDFs in custom order, split by page ranges / fixed chunk size / single-page ZIP (`fflate`), compress PDFs (`Lossless`, `Balanced 150 DPI`, `Strong 110 DPI` with byte reduction preview), convert PDF pages to PNG/JPEG ZIP or combine images into A4/native PDFs, add customizable text or logo watermarks, add configurable page numbers (`n`, `n / N`, `Page n of N`), export PDFs directly offline to Word (`.docx`) and PowerPoint (`.pptx`) archives, edit or scrub all PDF metadata, and flatten Panvas annotations into static PDF bytes.
- **Windows Explorer "Open with Panvas" & Single-Instance File Open**: Added non-destructive `SHCTX` NSIS file association registration in `build/installer.nsh` and lazy IPC (`electron/ipc/file-open.ts`, `window.panvas.fileOpen`) supporting `.pdf` (and forwarding `.docx`, `.pptx`, `.one`, `.onepkg`, `.onetoc2` when extensions are registered) across cold start, Windows `second-instance`, and macOS `open-file` with extension allowlisting, regular-file / 250 MiB bounds, one-shot path approval, and `requireTrustedSender` enforcement.
- **PDF Last-Visited Page & Reading Position Resume**: Added `pdfReadingPosition.ts` (200-entry LRU across `pageId` and `pdfDataId` keys) persisting active page, scroll offset, and zoom with debounced updates, synchronous `pagehide` / `beforeunload` / `visibilitychange` / unmount flushes, height-settled restoration, and a 2.5s `Resumed · Page X` banner.
- **Docked Drag-Resizable PDF Sidebar, LRU Cache & Centered Layout**: Centered single-page and two-page PDF layouts paired with a drag-resizable docked thumbnail sidebar (`pdfRenderCache.ts` bounded LRU lookahead pre-renderer) and non-overlapping 4-tier responsive footer controls.
- **Straight Vertical Scroll Lock**: Added single-axis `scrollAxisLock.ts` suppressing horizontal trackpad/wheel drift when PDF pages or notebook sheets fit the viewport horizontally.
- **True Split-Screen Study Mode**: Polymorphic `SplitSecondaryPane` supporting independent zoom, scroll, vertical/horizontal split ratios, pane swapping, and full-screen return pills synced with `fullscreenchange` and `Esc`.
- **Nested Notebooks & Sub-Sections**: Recursive hierarchical nesting up to 6 levels deep with cycle detection, ancestor breadcrumbs (`...` popover), recursive Trash suppression and orphan promotion, and Workspace Backup round-trip preservation.
- **PDF Page Organization, Outlines & Safe Hyperlinks**: Reorder, rotate 90 degrees CW/CCW, insert blank or external PDF pages, duplicate, and delete pages with atomic annotation/bookmark/thumbnail remapping and 1-step session undo, alongside collapsible PDF TOC outlines and protocol-whitelisted (`https:`, `http:`, `mailto:`, internal page) links in Read and Hand modes.
- **Focus / Pomodoro Timer & Study Statistics Dashboard**: TopBar Focus/Break timer presets (`25/5`, `50/10`, custom duration) with Web Audio chimes, isolated `Study & Stats` analytics (weekly/monthly/yearly totals, 52-week heatmap, daily subject goals, and idle-gated reminders).
- **Active Recall Tape & 3D Bookshelf**: Masking tape tool with 4 swatches, tap-to-reveal toggles, PNG compositing, pure-CSS 3D bookshelf library view, 10 Classic procedural Canvas 2D covers, custom cover image upload, editable/custom templates, and OneNote-style high-DPI PNG + vector copy (`Ctrl+C`).
- **Extension Contract, Optional IPC Bridges & Public Site Pages**: Isolated optional `src/ai/`, `proExtensionRegistry.ts`, and cover pack registries; added lazy `electron/ipc/secure-store.ts`, `electron/ipc/auth-protocol.ts` (`panvas://auth/callback`), refreshed landing page showcase media loops, and public pricing, delivery, refund, contact, privacy, and terms routes.

### Changed & Fixed

- **Responsive Toolbars & Vector Writing Tool Icons**: Updated primary/secondary toolbars with 5 custom vector SVG writing tool silhouettes (pen, pencil, marker, highlighter, eraser) and defaulted opening notebooks/PDFs to Edit + Hand navigation.
- **240 Hz rAF-Coalesced Wet Ink & Cloud Sync Preemption**: Coalesced pointer/stylus input on `requestAnimationFrame`, fixed curve chord fallbacks, deferred autosaves while drawing, and preempted background Cloud Sync workers during active pen input.
- **Security Hardening**: Hardened Electron `requireTrustedSender` checks across `file-open`, `auth-protocol`, and `secureStore`, preserved zero-wildcard CSP in checked-in `index.html`, and kept optional AI/extension seams strictly isolated at build time.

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
