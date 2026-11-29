import { Link } from 'wouter';
import { PublicPageShell } from './PublicPageShell';
import { PANVAS_RELEASE } from './releaseMetadata';

const coreItems = [
  'Unlimited local notebooks, infinite canvas, and handwritten vector ink',
  'Native PDF workspace with linked notes and annotations',
  '100% offline-first on Windows Desktop and browser IndexedDB',
  'Optional Google Drive backup (drive.file) and portable exports',
];

const proItems = [
  '2-hour free Pro trial included for every signed-in Panvas account',
  'Everything in Panvas Core plus Pro AI handwriting & study workflows',
  'BYOK / local model configuration and multi-device Pro lease sync',
  'Read-only guarantee on expiry: your notes and PDFs always remain readable',
];

export function PricingPage() {
  return (
    <PublicPageShell
      label="Pricing & Plans"
      title="Local first. Clear passes."
      intro="Panvas Core is MIT open source and free forever. Panvas Pro is available as simple prepaid 30-day or 365-day passes with no hidden auto-renewal."
      aside={<>PREPAID PRO PASSES<br />India: ₹200/mo · ₹2,000/yr<br />Global: $3/mo · $25/yr</>}
    >
      <div className="pp-pricing-wrap">
        <div className="pp-pricing-grid">
          <section className="pp-pricing-card" aria-label="Panvas Core">
            <div className="pp-pricing-head">
              <div>
                <h2>Panvas Core</h2>
                <p className="pp-pricing-price">₹0</p>
                <p className="pp-pricing-sub">Free forever · MIT Open Source</p>
              </div>
              <span className="pp-pricing-badge">Open Source</span>
            </div>
            <ul className="pp-pricing-list">
              {coreItems.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <div className="pp-cta-row">
              <Link href="/app" className="pp-btn pp-btn-secondary">Open Free Workspace</Link>
              <Link href="/download" className="pp-btn pp-btn-secondary">Download Desktop</Link>
            </div>
          </section>

          <section className="pp-pricing-card is-pro" aria-label="Panvas Pro">
            <div className="pp-pricing-head">
              <div>
                <h2>Panvas Pro</h2>
                <p className="pp-pricing-price">₹200<span style={{ fontSize: 16, fontWeight: 400 }}>/mo</span> · ₹2,000<span style={{ fontSize: 16, fontWeight: 400 }}>/yr</span></p>
                <p className="pp-pricing-sub">Or $3/mo · $25/yr outside India · 2h free trial</p>
              </div>
              <span className="pp-pricing-badge">Prepaid Pass</span>
            </div>
            <ul className="pp-pricing-list">
              {proItems.map((item) => <li key={item}>{item}</li>)}
            </ul>
            <div className="pp-cta-row">
              <Link href="/app/settings/account" className="pp-btn pp-btn-primary">Sign In / Start 2h Trial</Link>
              <a href={PANVAS_RELEASE.project.supportUrl} target="_blank" rel="noopener noreferrer" className="pp-btn pp-btn-secondary">Global (Buy Me a Coffee)</a>
            </div>
          </section>
        </div>

        <div className="pp-pricing-foot">
          <div className="pp-note">
            <strong>India Payments (Razorpay)</strong><br />
            Pay in INR via UPI, Cards, Netbanking, or Wallets for instant Pro pass activation inside Settings → Account.
          </div>
          <div className="pp-note">
            <strong>International Payments (Buy Me a Coffee)</strong><br />
            Contribute $3 (30d) or $25 (365d) using your Panvas email on{' '}
            <a href={PANVAS_RELEASE.project.supportUrl} target="_blank" rel="noopener noreferrer">Buy Me a Coffee</a>, then submit your receipt in Settings → Account (activated within 24h).
          </div>
        </div>
        <p className="pp-pricing-sub" style={{ marginTop: 18 }}>
          Policies: <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link> · <Link href="/refund">Refund Policy</Link> · <Link href="/delivery">Delivery Policy</Link> · <Link href="/contact">Contact</Link>
        </p>
      </div>
    </PublicPageShell>
  );
}
