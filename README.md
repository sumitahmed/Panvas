<p align="center">
  <img src="public/panvas_logo.png" alt="Panvas Logo" width="140" />
</p>

# Panvas

> **Local-first visual workspace for notes, handwriting, PDFs, and spatial thinking.**

<p align="center">
  <a href="https://github.com/sumitahmed/Panvas/releases/download/v0.17.3/Panvas-0.17.3-Setup.exe">
    <img src="https://img.shields.io/badge/Download-Windows_x64-243c4a?style=flat&logo=windows" alt="Download for Windows" />
  </a>
  <a href="https://panvas.vercel.app/app">
    <img src="https://img.shields.io/badge/Open-Panvas_Web-0284c7?style=flat" alt="Open Panvas Web" />
  </a>
  <a href="https://panvas.vercel.app/">
    <img src="https://img.shields.io/badge/Website-panvas.vercel.app-10b981?style=flat" alt="Website" />
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v0.17.3-blue.svg" alt="Version 0.17.3" />
  <img src="https://img.shields.io/badge/license-MIT-green.svg" alt="MIT License" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20Web-lightgrey.svg" alt="Platforms" />
  <img src="https://img.shields.io/badge/storage-Local--First-orange.svg" alt="Local First" />
</p>

---

![Panvas Hero Workspace](public/marketing-assets/handwriting-ocr-clean.webp)

<p align="center">
  <em>Think. Sketch. Write. Build.</em><br />
  A unified digital workspace combining structured notebook hierarchy, pressure-aware vector ink, PDF annotation, and an infinite canvas — keeping all data stored locally on your device.
</p>

---

## Why Panvas?

Most note apps force an annoying compromise: you either get rigid linear documents locked in someone else's cloud, or an unconstrained whiteboard that gets messy fast.

Panvas bridges structured notebooks and infinite canvases into a single, distraction-free environment. You get the depth of hierarchical notebooks with rich text and vector inking, alongside a spatial diagramming canvas and PDF workbench — with zero mandatory cloud accounts, zero telemetry lock-in, and full ownership of your local files.

---

## Features

- **Structured Notebooks & Infinite Canvas**: Full workspace hierarchy (`Workspace -> Folder -> Recursive Notebooks -> Nested Sections -> Pages`) paired with Tiptap rich text (A4 continuation, code blocks, tables, KaTeX math), editable and custom page templates, and spatial diagramming powered by Excalidraw.
- **Handwriting & Wet Ink**: Pressure-aware 240 Hz `requestAnimationFrame`-coalesced vector ink, palm rejection, smart erasing, rulers, custom vector writing tool icons, PNG + vector copy (`Ctrl+C`), and Cloud Sync preemption while drawing.
- **Free Direct PDF Content Editor**: Edit, restyle, or delete existing PDF text; add vector text boxes; move, resize, replace, or delete embedded PDF images; insert images (PNG/JPEG/WebP) and drawn signatures; apply reversible whiteouts or irreversible 200 DPI redactions; and fill or flatten interactive AcroForm fields.
- **Free Offline PDF Studio**: Merge PDFs, split or extract pages (including `.zip` batches), compress PDFs (`Lossless` / `150 DPI` / `110 DPI`), convert PDF <-> PNG/JPG, apply text watermarks and page numbers, export offline to `.docx` and `.pptx`, edit or 1-click scrub PDF metadata, flatten annotations, and organize pages (reorder, rotate, duplicate, delete, insert blank or external PDF).
- **PDF Reading & Navigation**: Docked drag-resizable Thumbnails & TOC Outline sidebar, clickable whitelisted PDF hyperlinks, centered pages, bounded LRU lookahead scroll cache, straight vertical scroll lock, and automatic last-visited page resume on reopen.
- **Windows "Open with Panvas"**: Non-destructive Windows Explorer context-menu registration (`.pdf`, `.docx`, `.pptx`, `.one`, `.onepkg`, `.onetoc2`) without hijacking existing default apps, backed by single-instance IPC routing.
- **Study Workflows & Personalization**: 3D Bookshelf view, 10 Classic procedural stationery covers plus custom image covers, Split-Screen view, Active Recall Tape masking tool, Focus / Pomodoro timer, local Study & Stats dashboard, and a 4-tier responsive toolbar.
- **Local-First Storage**: Desktop files are stored on disk under `Documents/Panvas/` (atomic write queue); web workspaces persist in origin-scoped Dexie IndexedDB with full JSON backup export/import.

### What's New in v0.17.3

- Eliminated periodic multi-second freezes and multi-GB RAM spikes during long study sessions by moving desktop rollback snapshots to a streaming disk store in Electron Main (`diskRollbackSnapshotStore.ts`), separating Web IndexedDB snapshot summaries, adding a 30-minute Upload-Only snapshot cooldown and 4-way Drive metadata batching, isolating foreground vs background `WriteQueue` lanes, adding OneDrive lock-safe JSON reads, and baking dark-mode PDF rasters off steady-state CSS filters.
- Added cross-page and cross-document clipboard support (`Ctrl+C`, `Ctrl+X`, `Ctrl+V`) for strokes, pasted images, shapes, text boxes, and sticky notes across PDF pages and Notebook pages, plus full PDF Notes utilities parity (`NotebookContextMenu`, `Copy Page/Selection as Image`, handwriting conversion, `/sticky`, persisted PDF Undo/Redo) and a scroll-locked Image Crop overhaul (`Free`, `1:1`, `4:3`, `16:9`, live readout, `Enter` apply, `Ctrl+Z` undo).
- Added workspace wheel fallback for stylus barrel scroll buttons, redirected unmatched Desktop routes to `/app/library`, switched `TopBar` to a non-overlapping 3-track CSS Grid with compact narrow-window Timer and Sync controls, fixed sub-`xl` Notebook `Page & view` drawer visibility, fixed a React `#311` hook crash on narrow PDF resizes, and moved the narrow PDF overlay sidebar out of flex flow.

| Structured Notebooks & Ink | Spatial Canvas |
|:---:|:---:|
| ![Notebooks & Ink](public/marketing-assets/notebooks-templates-clean.webp) | ![Spatial Canvas](public/marketing-assets/spatial-canvas-clean.webp) |
| **PDF Annotation Workbench** | **Ink Gestures & Stationery** |
| ![PDF Annotation](public/marketing-assets/pdf-workbench-clean.webp) | ![Ink Gestures](public/marketing-assets/ink-gestures-clean.webp) |

---

## Download

### Windows (Desktop)
- **Panvas v0.17.3 (64-bit)**: Download the [Windows installer](https://github.com/sumitahmed/Panvas/releases/download/v0.17.3/Panvas-0.17.3-Setup.exe) or [portable EXE](https://github.com/sumitahmed/Panvas/releases/download/v0.17.3/Panvas-0.17.3-Portable.exe) from the [v0.17.3 release](https://github.com/sumitahmed/Panvas/releases/tag/v0.17.3).
- **SHA-256 Checksum Verification**: Verify the downloaded installer against the official checksum published in `SHA256SUMS.txt`:
  ```powershell
  Get-FileHash Panvas-0.17.3-Setup.exe -Algorithm SHA256
  # SHA-256: 5b52e693adf185badff53ec4623aab792f6e59bc26e4214d2669c48d01c5b9c2 (300,295,674 bytes)

  Get-FileHash Panvas-0.17.3-Portable.exe -Algorithm SHA256
  # SHA-256: 5fab97d5ae62b5b751e93977e29b4be85eaa1b320ea01f4fc1f1788b87a5c5ec (299,979,611 bytes)
  ```
  *The v0.17.3 installer and portable EXE are unsigned and may trigger SmartScreen. Check the [published SHA-256 manifest](https://github.com/sumitahmed/Panvas/releases/download/v0.17.3/SHA256SUMS.txt) before running either file.*

### Web
- **Browser App**: Launch [panvas.vercel.app/app](https://panvas.vercel.app/app) to use Panvas directly in Chromium, Firefox, or Safari (stored in origin-scoped IndexedDB).

---

## Local-first by design

Your data stays on your machine:
- **Desktop**: Workspaces, pages, and media attachments are saved directly to `Documents/Panvas/` (or a custom root folder configured in Settings). Writes use an atomic queue with retry logic to avoid corruption.
- **Web**: Workspaces are saved to origin-scoped IndexedDB via Dexie.
- **Cloud Sync**: Optional Google Drive sync uses content hashes, common baselines and explicit conflict decisions. The example configuration disables it; ordinary editing needs no account. A local test provider is not evidence of live Google Drive acceptance.

For complete data schemas and persistence flow, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/STORAGE_AND_PERSISTENCE.md](docs/STORAGE_AND_PERSISTENCE.md).

---

## Build from source

Prerequisites: **Node.js 24 LTS** (the CI/container toolchain uses 24.21.0), **npm**, and **Git**. Node 22.18+ is also declared compatible. Node 20 cannot run the current TypeScript test workflow.

```bash
# 1. Clone the repository
git clone https://github.com/sumitahmed/Panvas.git
cd Panvas

# 2. Install dependencies
npm ci

# 3. Start local development
# Web / Vite dev server (open http://localhost:3000/app)
npm run dev:web

# Desktop / Electron app
npm start

# 4. Run tests and type checks
npm run typecheck
npm test
npm run build

# Web production bundle (includes the landing/public routes and /app)
npm run build:web

# Native Windows installer; optional additional portable executable
npm run package:win -- --portable
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for detailed development workflows and debugging guidelines.

## Docker

Docker runs the web app. Electron remains a native Windows application. There is no Panvas API/database container to provision.

```bash
docker compose --env-file .env.example up --build -d --wait
# Open http://localhost:8080/app (landing page: http://localhost:8080/)
docker compose --env-file .env.example logs --tail=100
docker compose --env-file .env.example down

# Development with source hot reload on http://localhost:3000/app
docker compose --env-file .env.example -f compose.dev.yaml up --build
```

Workspace data is stored in **your browser**, scoped to the origin, and survives container restarts. Changing hostname/port creates another browser storage origin. Back up before changing origins or clearing site data. Remote access needs HTTPS for clipboard, recording, OAuth and offline-shell APIs. See [Docker operations](docs/DOCKER.md) for configuration, health checks, updates and development tests.

## Release verification

**v0.1.11** is the stable release. Its installer and portable EXE were downloaded anonymously after publication and their SHA-256 hashes matched the tested local artifacts. The previous releases remain available.

See the [release notes](docs/RELEASE_NOTES_v0.1.11.md), [verification scope and limitations](docs/RELEASE_VERIFICATION_v0.1.11.md), [release workflow](docs/RELEASE_READINESS.md), and [troubleshooting](docs/TROUBLESHOOTING.md).

---

## Architecture

```mermaid
flowchart LR
    User[User Input] --> UI[React UI & Canvas]
    UI --> Engine[Notebook & Inking Engines]
    Engine --> Repos[Repository Layer]
    Repos -->|Desktop| IPC[IPC Bridge] --> Files[(Documents/Panvas/)]
    Repos -->|Web| Dexie[(IndexedDB Storage)]
```

The renderer coordinates the user interface and domain logic. Filesystem access is strictly isolated through Electron's `contextBridge` and validated IPC handlers.

Detailed references:
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Subsystem boundaries and execution flow
- [docs/DATA_MODEL.md](docs/DATA_MODEL.md) — Entity models and schemas
- [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) — Inking and canvas coordinate systems

---

## Contributing

Panvas is free, open-source software built for the community. Contributions are very welcome!

- **[Report a Bug](https://github.com/sumitahmed/Panvas/issues/new?template=bug_report.md)** — Found an issue? Let us know with steps to reproduce.
- **[Request a Feature](https://github.com/sumitahmed/Panvas/issues/new?template=feature_request.md)** — Share ideas for improvements or new capabilities.
- **[Contributor Roadmap](docs/CONTRIBUTOR_ROADMAP.md)** — See planned areas where community help is most valuable.
- **[Contributing Guidelines](CONTRIBUTING.md)** — Read before opening pull requests.
- **[Code of Conduct](CODE_OF_CONDUCT.md)** — Our community standards.

---

## Roadmap

- **v0.1.x**: Stability hardening, stylus gesture polish, responsive layout refinements, and test expansion.
- **Future**: Native macOS & Linux packaging, mobile companion app, handwriting recognition enhancements, and additional sync providers (e.g. OneDrive).

Read the detailed roadmap in [docs/ROADMAP.md](docs/ROADMAP.md).

---

## Support Panvas

Panvas is free and open source. If you find Panvas useful, you can support the project by:
- Giving the repository a ⭐ on [GitHub](https://github.com/sumitahmed/Panvas)
- Reporting bugs and suggesting features
- Contributing code, tests, or documentation

If you'd like to support ongoing development, you can buy me a coffee:

<a href="https://buymeacoffee.com/sumitahmed" target="_blank">
  <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="60" width="217" />
</a>
---

## Security

Please report security vulnerabilities privately via [GitHub Security Advisories](https://github.com/sumitahmed/Panvas/security/advisories). For our vulnerability disclosure process, see [SECURITY.md](SECURITY.md).

---

## License

Panvas is licensed under the [MIT License](LICENSE).  
Third-party notices and licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
