// ============================================
// Panvas — Landing Showcase Media Registry
// Single source of truth for the two drop-in motion video slots
// and all 10 verified .webp screenshots captured from live Panvas Core & Pro.
// ============================================

/**
 * VIDEO SHOWCASE SLOT 1 (Hero — Panvas Core Everyday Workflow)
 * Drop your OpenScreen / motion-edited recording into `public/media/`
 * (e.g. `'/media/panvas-hero-showcase.mp4'` or `'/media/panvas-hero-showcase.webp'`).
 * While empty, ShowcaseMediaFrame renders `HERO_SHOWCASE_POSTER_SRC` cleanly.
 */
export const HERO_SHOWCASE_VIDEO_SRC = '/media/panvas-hero-showcase.mp4';
export const HERO_SHOWCASE_POSTER_SRC = '/images/landing/hero-poster.webp';

/**
 * VIDEO SHOWCASE SLOT 2 (Body — Panvas Pro + Pricing Spotlight)
 * Drop your Pro workflow motion recording into `public/media/`
 * (e.g. `'/media/panvas-pro-showcase.mp4'` or `'/media/panvas-pro-showcase.webp'`).
 * While empty, ShowcaseMediaFrame renders `PRO_SHOWCASE_POSTER_SRC` cleanly.
 */
export const PRO_SHOWCASE_VIDEO_SRC = '/media/panvas-pro-showcase.mp4';
export const PRO_SHOWCASE_POSTER_SRC = '/images/landing/pro-showcase-poster.webp';

export const V0117_MEDIA = {
  ai: {
    src: '/images/landing/feature-ai-assistant.webp',
    width: 1024,
    height: 588,
    alt: 'Panvas AI docked right sidebar showing user prompt, streamed KaTeX derivation, open / slash command menu, mode switcher, and Gemini 3.5 Flash Lite model selector',
  },
  aiTools: {
    src: '/images/landing/feature-ai-tools-mcp.webp',
    width: 341,
    height: 450,
    alt: 'Panvas AI Actions & Tools menu showing Attach Image, Attach PDF / File, Web Search, MCP Tools, Active Page Context, and Study Workflows (/quiz, /flashcards, /diagram)',
  },
  word: {
    src: '/images/landing/feature-word-studio.webp',
    width: 1024,
    height: 640,
    alt: 'Panvas native Word (.docx) Studio open with formatted headings, bullet lists, quorum table, ink toggle, and Export .docx controls',
  },
  slides: {
    src: '/images/landing/feature-slides-studio.webp',
    width: 1024,
    height: 642,
    alt: 'Panvas native PowerPoint (.pptx) Studio displaying a 16:9 lecture slide, 3-slide thumbnail rail, speaker notes, and Export .pptx',
  },
  onenote: {
    src: '/images/landing/feature-onenote-import.webp',
    width: 553,
    height: 506,
    alt: 'Panvas local WebAssembly OneNote Importer supporting .one, .onetoc2, and .onepkg archives with ink contrast options',
  },
  pdfSplit: {
    src: '/images/landing/feature-pdf-split.webp',
    width: 1024,
    height: 656,
    alt: 'Panvas Split-Screen workspace showing a Cornell study notebook beside an imported multi-page lecture PDF',
  },
  flashcards: {
    src: '/images/landing/feature-flashcards.webp',
    width: 1024,
    height: 636,
    alt: 'Panvas SM-2 Flashcards Studio displaying an active review card with revealed answer and Again, Hard, Good, and Easy rating intervals',
  },
  videoPip: {
    src: '/images/landing/feature-video-pip.webp',
    width: 1024,
    height: 656,
    alt: 'Panvas Lecture Video Player docked beside a notebook with seek controls and clickable [00:02] and [00:05] timestamp notes',
  },
  coversPro: {
    src: '/images/landing/feature-covers-pro.webp',
    width: 809,
    height: 766,
    alt: 'Panvas Cover Studio Pro displaying Halftone generative art covers including Riso Sunburst, Overprint Rings, Duotone Swell, and live 3D spine preview',
  },
  bookshelf: {
    src: '/images/landing/feature-bookshelf.webp',
    width: 1500,
    height: 1039,
    alt: 'Panvas 3D Bookshelf displaying tactile notebook covers alongside Docs, Canvases, PDFs, and Slides library filters',
  },
} as const;
