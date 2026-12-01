import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { Link } from 'wouter';
import { captureEvent } from '@/lib/analytics';
import { PRO_SHOWCASE_POSTER_SRC, PRO_SHOWCASE_VIDEO_SRC, V0117_MEDIA } from './showcaseMedia';
import { ShowcaseMediaFrame } from './ShowcaseMediaFrame';
import './landing-v0117.css';

const easeOut = [0.22, 1, 0.36, 1] as const;

const AI_CHIPS = [
  ['Web Search', true],
  ['MCP Tools', true],
  ['Attach Image & PDF', true],
  ['Active Page Context', true],
  ['/quiz · /solve · /flashcards · /diagram', false],
  ['Edit Page · 1-Click Undo', false],
  ['BYOK & Local Ollama / LM Studio', false],
] as const;

const BENTO = [
  {
    tag: 'Word · .docx',
    title: 'Native Word Studio inside sections.',
    copy: 'Create, import, edit, and round-trip export formatted .docx reports with tables and ink markup right next to your notes.',
    media: V0117_MEDIA.word,
    cls: 'is-wide',
  },
  {
    tag: 'OneNote · WASM',
    title: 'Local OneNote import.',
    copy: 'Bring .one, .onetoc2, and .onepkg archives home with editable ink and nested sections — parsed locally with zero cloud upload.',
    media: V0117_MEDIA.onenote,
    cls: 'is-narrow',
    square: true,
  },
  {
    tag: 'PowerPoint · .pptx',
    title: '16:9 Slide Decks & speaker notes.',
    copy: 'Author and annotate native .pptx presentations with a slide thumbnail rail, ink tools, presenter notes, and direct export.',
    media: V0117_MEDIA.slides,
    cls: 'is-narrow',
  },
  {
    tag: 'PDF · Split & Convert',
    title: 'Split-Screen & PDF-to-Notebook.',
    copy: 'Study lecture PDFs side-by-side with Cornell notes, or convert static handouts into editable text, figures, and strokes.',
    media: V0117_MEDIA.pdfSplit,
    cls: 'is-wide',
  },
] as const;

const STUDY_CARDS = [
  {
    tag: 'Active Recall · SM-2',
    title: 'Flashcards Studio linked to your notes.',
    copy: 'Turn highlighted passages into spaced-repetition decks with source-page jumps and Again, Hard, Good, and Easy SM-2 intervals.',
    media: V0117_MEDIA.flashcards,
  },
  {
    tag: 'Lectures · PiP & [MM:SS]',
    title: 'Lecture Video Player & timestamps.',
    copy: 'Watch local recordings or YouTube lectures in Split View or floating PiP and stamp clickable [MM:SS] links directly into notes.',
    media: V0117_MEDIA.videoPip,
  },
] as const;

const Img = ({ m }: { m: { src: string; width: number; height: number; alt: string } }) => (
  <picture className="pl-showcase-pic">
    <source type="image/webp" srcSet={encodeURI(m.src)} />
    <img src={encodeURI(m.src)} alt={m.alt} width={m.width} height={m.height} loading="eager" decoding="async" />
  </picture>
);

export default function LandingV0117Sections() {
  const reduce = useReducedMotion();
  const reveal = reduce
    ? undefined
    : { opacity: [0.92, 1], transform: ['translate3d(0,14px,0)', 'translate3d(0,0,0)'] };

  return (
    <>
      {/* Flagship Band A: Panvas AI Studio */}
      <section className="pl-section pl-v17-band pl-ai-band" id="panvas-ai" data-scroll-scene>
        <div className="pl-section-inner">
          <div className="pl-section-heading pl-v17-band-head">
            <div>
              <span className="pl-eyebrow">Panvas AI Studio · Docked or Floating</span>
              <h2>Read your page.<br /><em>Answer in place.</em></h2>
            </div>
            <div>
              <p>Panvas AI reads your active notebook, PDF, or canvas, connects to live Web Search and MCP tools, accepts image and PDF attachments, streams Markdown and KaTeX right beside your notes, and applies structured page edits with 1-click Undo — using your own API key or local Ollama and LM Studio models.</p>
              <span className="pl-sketch-note">web search, MCP tools, or completely offline with Ollama ✧</span>
            </div>
          </div>

          <div className="pl-ai-stage">
            <div className="pl-ai-chips" aria-label="Panvas AI tools and workflow commands">
              {AI_CHIPS.map(([label, accent]) => (
                <span key={label} className={'pl-ai-chip' + (accent ? ' is-accent' : '')}>{label}</span>
              ))}
            </div>
            <div className="pl-ai-showcase">
              <motion.div
                className="pl-ai-frame"
                initial={false}
                whileInView={reveal}
                viewport={{ once: true, amount: 0.15 }}
                transition={{ duration: 0.42, ease: easeOut }}
              >
                <div className="pl-ai-viewport">
                  <Img m={V0117_MEDIA.ai} />
                </div>
              </motion.div>
              <motion.aside
                className="pl-ai-tools-card"
                aria-label="Panvas AI Actions, Tools and MCP popover"
                initial={false}
                whileInView={reveal}
                viewport={{ once: true, amount: 0.15 }}
                transition={{ duration: 0.42, delay: reduce ? 0 : 0.08, ease: easeOut }}
              >
                <span className="pl-v17-kicker">+ Actions, Tools &amp; MCP</span>
                <div className="pl-ai-tools-viewport">
                  <Img m={V0117_MEDIA.aiTools} />
                </div>
                <p className="pl-ai-tools-cap">Toggle live Web Search, MCP Tools, Active Page Context, or attach images &amp; PDFs straight from the composer.</p>
              </motion.aside>
            </div>
            <div className="pl-ai-foot">
              <span>Panvas AI docked beside Cornell notes · Slash commands, Web Search, MCP Tools &amp; image/PDF attachments</span>
              <span>Actual product capture</span>
            </div>
          </div>
        </div>
      </section>

      {/* Flagship Band B: Office Studios, OneNote Import & PDF-to-Editable-Notebook */}
      <section className="pl-section pl-v17-band" id="v0117-studios" data-scroll-scene>
        <div className="pl-section-inner">
          <div className="pl-section-heading pl-v17-band-head">
            <div>
              <span className="pl-eyebrow">Native Studios &amp; Importers · v0.1.17</span>
              <h2>Word, Slides, OneNote, PDF.<br /><em>All on one shelf.</em></h2>
            </div>
            <div>
              <p>Author native .docx documents and .pptx decks inside notebook sections, import legacy OneNote archives locally via WebAssembly, and convert static PDFs into editable pages.</p>
              <span className="pl-sketch-note">no tab sprawl. no cloud lock-in.</span>
            </div>
          </div>

          <div className="pl-bento-grid">
            {BENTO.map((card, i) => (
              <motion.article
                key={card.tag}
                className={'pl-bento-card ' + card.cls}
                initial={false}
                whileInView={reveal}
                viewport={{ once: true, amount: 0.15 }}
                transition={{ duration: 0.38, delay: reduce ? 0 : i * 0.05, ease: easeOut }}
              >
                <div className="pl-bento-meta">
                  <span className="pl-v17-kicker">{card.tag}</span>
                  <span className="pl-v17-kicker">Panvas Pro</span>
                </div>
                <h3>{card.title}</h3>
                <p>{card.copy}</p>
                <div className={'pl-bento-media' + ('square' in card && card.square ? ' is-square' : '')}>
                  <Img m={card.media} />
                </div>
              </motion.article>
            ))}
          </div>
        </div>
      </section>

      {/* Flagship Band C: Active Recall, Lecture Video PiP & 52 Designer Covers */}
      <section className="pl-section pl-v17-band" id="v0117-study" data-scroll-scene>
        <div className="pl-section-inner">
          <div className="pl-section-heading pl-v17-band-head">
            <div>
              <span className="pl-eyebrow">Active Recall &amp; Craft · v0.1.17</span>
              <h2>Study deeper.<br /><em>Bind it your way.</em></h2>
            </div>
            <div>
              <p>Spaced-repetition flashcards, split-screen lecture videos with clickable timestamps, and 52 generative designer covers on a 3D bookshelf.</p>
              <span className="pl-sketch-note">built for the long semester.</span>
            </div>
          </div>

          <div className="pl-study-grid">
            {STUDY_CARDS.map((card, i) => (
              <motion.article
                key={card.tag}
                className="pl-bento-card"
                initial={false}
                whileInView={reveal}
                viewport={{ once: true, amount: 0.15 }}
                transition={{ duration: 0.38, delay: reduce ? 0 : i * 0.06, ease: easeOut }}
              >
                <div className="pl-bento-meta">
                  <span className="pl-v17-kicker">{card.tag}</span>
                  <span className="pl-v17-kicker">Panvas Pro</span>
                </div>
                <h3>{card.title}</h3>
                <p>{card.copy}</p>
                <div className="pl-bento-media">
                  <Img m={card.media} />
                </div>
              </motion.article>
            ))}

            <motion.article
              className="pl-study-covers"
              initial={false}
              whileInView={reveal}
              viewport={{ once: true, amount: 0.15 }}
              transition={{ duration: 0.4, ease: easeOut }}
            >
              <div>
                <span className="pl-v17-kicker">52 Designer Covers · Core + Pro</span>
                <h3>Generative art covers &amp; a 3D bookshelf.</h3>
                <p>Classic linen and leather covers are free in Core. Panvas Pro unlocks ASCII, Mosaic, Risograph Halftone, Cyber/Y2K, and Subject collections with matching 3D spines and custom cover uploads.</p>
                <span className="pl-sketch-note pl-covers-note">every subject looks unmistakably yours.</span>
              </div>
              <div className="pl-covers-pair">
                <figure><Img m={V0117_MEDIA.coversPro} /></figure>
                <figure><Img m={V0117_MEDIA.bookshelf} /></figure>
              </div>
            </motion.article>
          </div>
        </div>
      </section>

      {/* Flagship Band D: Video Showcase Slot 2 — Panvas Pro + Pricing Spotlight */}
      <section className="pl-section pl-pro" id="panvas-pro" data-scroll-scene>
        <div className="pl-section-inner pl-pro-grid">
          <div className="pl-section-copy">
            <span className="pl-eyebrow">Panvas Pro · Prepaid Passes</span>
            <h2>Panvas Pro.<br /><em>Plain passes.</em></h2>
            <p>Panvas Core stays free and MIT open source forever. Add Panvas Pro with transparent prepaid passes — zero subscriptions, zero hidden auto-renewal.</p>
            <dl className="pl-pro-ledger">
              <div className="pl-pro-row">
                <dt>India · Razorpay</dt>
                <dd><strong>₹200 / month</strong> or <strong>₹2,000 / year</strong> — prepaid 30-day or 365-day passes via UPI, Cards, or Netbanking. No auto-debit.</dd>
              </div>
              <div className="pl-pro-row">
                <dt>Outside India</dt>
                <dd><strong>$3 / month</strong> or <strong>$25 / year</strong> via Buy Me a Coffee.</dd>
              </div>
              <div className="pl-pro-row">
                <dt>2-Hour Free Trial</dt>
                <dd>No card required — unlock all Pro studios directly in Settings → Account.</dd>
              </div>
              <div className="pl-pro-row">
                <dt>Read-Only Guarantee</dt>
                <dd>If Pro ends, every <code>.docx</code>, <code>.pptx</code>, OneNote notebook, flashcard deck, and export stays readable and exportable on your device.</dd>
              </div>
            </dl>
            <div className="pl-actions pl-pro-actions">
              <Link
                href="/app/settings/account"
                className="pl-button pl-button-primary"
                onClick={() => captureEvent('cta_click', { placement: 'pro_start_trial' })}
              >
                Start 2-Hour Free Trial <ArrowRight aria-hidden="true" />
              </Link>
              <Link href="/pricing" className="pl-button pl-button-secondary">
                Full Free vs. Pro Comparison
              </Link>
            </div>
          </div>

          <div className="pl-pro-stage">
            <span className="pl-sketch-note">study with AI, right beside your notes <span aria-hidden="true">✧</span></span>
            <div className="pl-hero-depth pl-pro-depth">
              <ShowcaseMediaFrame
                videoSrc={PRO_SHOWCASE_VIDEO_SRC}
                posterSrc={PRO_SHOWCASE_POSTER_SRC}
                alt="Panvas Pro workspace with Panvas AI docked beside Cornell study notes showing user prompt, KaTeX derivation, takeaways, and full model & mode composer"
                width={1024}
                height={588}
                priority="lazy"
              />
              <span className="pl-hero-edge" aria-hidden="true" />
            </div>
            <div className="pl-hero-caption">
              <span>Panvas Pro · Live AI, Office studios &amp; active recall</span>
              <span>Prepaid passes · No lock-in ↗</span>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
