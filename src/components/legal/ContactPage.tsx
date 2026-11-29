import { Link } from 'wouter';
import { PublicDocument, PublicPageShell } from '@/components/marketing/PublicPageShell';
import { PANVAS_RELEASE } from '@/components/marketing/releaseMetadata';

export function ContactPage() {
  const { legalName, operatingLocation, creatorEmail, creatorEmailUrl, creatorWebsiteUrl, githubRepoUrl, githubIssuesUrl, supportUrl } = PANVAS_RELEASE.project;
  return (
    <PublicPageShell
      label="Support / Contact"
      title="Contact & Operator Details."
      intro="Direct merchant, billing support, and open-source project contact details for Panvas."
      aside={<>MERCHANT DETAILS<br />{legalName}<br />{operatingLocation}</>}
    >
      <PublicDocument>
        <div className="pp-contact-grid">
          <div className="pp-contact-card">
            <h3>Operator & Location</h3>
            <p><strong>{legalName}</strong> (Independent Developer, Panvas)</p>
            <p>Operating Location: {operatingLocation}</p>
            <p>Website: <a href={creatorWebsiteUrl} target="_blank" rel="noreferrer">{creatorWebsiteUrl}</a></p>
          </div>
          <div className="pp-contact-card">
            <h3>Billing & Support Email</h3>
            <p><a href={creatorEmailUrl}>{creatorEmail}</a></p>
            <p>Typical response time: 24–48 hours (IST business days).</p>
            <p>Global support link: <a href={supportUrl} target="_blank" rel="noopener noreferrer">Buy Me a Coffee</a></p>
          </div>
        </div>
        <section>
          <span className="pp-section-index">01</span>
          <div>
            <h2>Billing, refunds & account requests</h2>
            <p>For Razorpay or Buy Me a Coffee activation checks, 7-day refund requests (<Link href="/refund">Refund Policy</Link>), or account deletion requests, email <a href={creatorEmailUrl}>{creatorEmail}</a> from your Panvas account email and include your payment or receipt ID.</p>
          </div>
        </section>
        <section>
          <span className="pp-section-index">02</span>
          <div>
            <h2>Bug reports & open-source community</h2>
            <p>For Panvas Core bugs, feature requests, and release verification, open an issue on the <a href={githubIssuesUrl} target="_blank" rel="noreferrer">GitHub Issues</a> tracker or inspect source releases at <a href={githubRepoUrl} target="_blank" rel="noreferrer">{githubRepoUrl}</a>.</p>
          </div>
        </section>
      </PublicDocument>
    </PublicPageShell>
  );
}
