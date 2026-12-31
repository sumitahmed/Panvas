import { useEffect, type ReactNode } from 'react';
import { ArrowUpRight, Coffee, Github, Globe, Mail } from 'lucide-react';
import { Link, useLocation } from 'wouter';
import { PANVAS_LOGO_SRC } from '@/lib/brand';
import { PANVAS_RELEASE } from './releaseMetadata';
import './public-pages.css';

const pages = [
  ['/pricing', 'Pricing'],
  ['/download', 'Download'],
  ['/roadmap', 'Roadmap'],
  ['/privacy', 'Privacy'],
  ['/terms', 'Terms'],
  ['/contact', 'Contact'],
] as const;

export type PublicSectionItem = readonly [index: string, heading: string, body: ReactNode];

export function PublicPageShell({ label, title, intro, children, aside }: { label: string; title: string; intro: string; children: ReactNode; aside?: ReactNode }) {
  const [location] = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [location]);
  return <div id="top" className="pp-shell">
    <header className="pp-header">
      <Link href="/" className="pp-brand"><img src={PANVAS_LOGO_SRC} alt="" /><b>Panvas</b></Link>
      <nav aria-label="Public pages">{pages.map(([href, text]) => <Link key={href} href={href} aria-current={location === href ? 'page' : undefined}>{text}</Link>)}</nav>
      <Link href="/app" className="pp-home">Open Panvas <ArrowUpRight size={14} /></Link>
    </header>
    <main>
      <section className="pp-hero">
        <div><span className="pp-kicker">{label}</span><h1>{title}</h1><p>{intro}</p></div>
        {aside && <aside>{aside}</aside>}
      </section>
      <div className="pp-rule" aria-hidden="true"><span /></div>
      {children}
    </main>
    <footer className="pp-footer">
      <div className="pp-footer-brand"><img src={PANVAS_LOGO_SRC} alt="" /><p>Structured when you need it.<br />Local by default.</p></div>
      <nav aria-label="Footer navigation">
        <div><span>Product</span><Link href="/">Home</Link><Link href="/pricing">Pricing</Link><Link href="/download">Download</Link><Link href="/roadmap">Roadmap</Link></div>
        <div><span>Trust</span><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><Link href="/security">Security</Link><Link href="/refund">Refund Policy</Link><Link href="/delivery">Delivery Policy</Link></div>
        <div><span>Open source</span><a href={PANVAS_RELEASE.project.githubRepoUrl} target="_blank" rel="noreferrer"><Github size={14} />Repository</a><a href={PANVAS_RELEASE.project.githubReleasesUrl} target="_blank" rel="noreferrer">Releases</a><a href={PANVAS_RELEASE.project.githubIssuesUrl} target="_blank" rel="noreferrer">Issues</a></div>
        <div><span>Creator</span><a href={PANVAS_RELEASE.project.creatorGithubUrl} target="_blank" rel="noreferrer"><Github size={14} />Sumit Ahmed</a><a href={PANVAS_RELEASE.project.creatorWebsiteUrl} target="_blank" rel="noreferrer"><Globe size={14} />Portfolio</a><a href={PANVAS_RELEASE.project.supportUrl} target="_blank" rel="noopener noreferrer"><Coffee size={14} />Buy Me a Coffee</a><Link href="/contact">Contact</Link><a href={PANVAS_RELEASE.project.creatorEmailUrl}><Mail size={14} />Email</a></div>
      </nav>
      <div className="pp-footer-bottom"><small>© {PANVAS_RELEASE.project.year} Panvas · {PANVAS_RELEASE.project.legalName}</small><button type="button" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} style={{ background: 'none', border: 0, padding: 0, color: 'inherit', fontSize: '11px', cursor: 'pointer' }}>Back to top ↑</button></div>
    </footer>
  </div>;
}

export function PublicDocument({ children }: { children: ReactNode }) {
  return <article className="pp-document">{children}</article>;
}

export function PublicSections({ sections }: { sections: readonly PublicSectionItem[] }) {
  return (
    <PublicDocument>
      {sections.map(([index, heading, body]) => (
        <section key={index}>
          <span className="pp-section-index">{index}</span>
          <div>
            <h2>{heading}</h2>
            {body}
          </div>
        </section>
      ))}
    </PublicDocument>
  );
}
