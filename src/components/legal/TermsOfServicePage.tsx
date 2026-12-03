import { Link } from 'wouter';
import { PublicPageShell, PublicSections, type PublicSectionItem } from '@/components/marketing/PublicPageShell';
import { PANVAS_RELEASE } from '@/components/marketing/releaseMetadata';

const sections: readonly PublicSectionItem[] = [
  ['01', 'Using Panvas & accounts', <p>Panvas Core is MIT-licensed local workspace software that works without an account. Signing in with a Panvas account (via Supabase Auth using email/password or Google) lets you activate a Pro trial, purchase prepaid Pro passes, and verify offline-capable leases on your devices.</p>],
  ['02', 'Prepaid Pro passes & 2-hour trial', <p>Eligible accounts receive a one-time 2-hour free Pro trial. Prepaid Panvas Pro passes unlock 30 days (₹200 INR / $3 USD) or 365 days (₹2,000 INR / $25 USD) of Pro features via Razorpay (India) or Buy Me a Coffee (international). Passes do not auto-renew; expired passes preserve a 48-hour signed grace window before reverting to Core.</p>],
  ['03', 'Read-only guarantee & user content', <p>You retain full ownership of everything you create, import, or export. If a trial or Pro pass expires, your existing notebooks, canvases, and PDFs remain locally readable and exportable—only Pro feature generation pauses until renewed. Keep independent backups of important work.</p>],
  ['04', 'Acceptable use & AI disclaimer', <p>You may not abuse accounts, forge payment receipts, share credentials commercially, or attempt to bypass entitlement verification or rate limits. Optional BYOK and local AI features provide assistive output that may be inaccurate; verify important academic, technical, or financial results independently.</p>],
  ['05', 'Warranty, liability & governing law', <>
    <p>Panvas is provided "as is" without express or implied warranties to the extent permitted by law. To the maximum extent permitted by applicable law, the developer’s aggregate liability arising from Panvas Pro is limited to the fees you paid for passes in the preceding 12 months.</p>
    <p>Operated by {PANVAS_RELEASE.project.legalName} ({PANVAS_RELEASE.project.operatingLocation}). These terms are governed by the laws of India, with exclusive jurisdiction in the competent courts of West Bengal, India. See <Link href="/refund">Refund Policy</Link>, <Link href="/delivery">Delivery Policy</Link>, and <Link href="/contact">Contact</Link> or email <a href={PANVAS_RELEASE.project.creatorEmailUrl}>{PANVAS_RELEASE.project.creatorEmail}</a>.</p>
  </>],
];

export function TermsOfServicePage() {
  return (
    <PublicPageShell
      label="Trust / Terms"
      title="Terms of Service."
      intro="Clear terms covering MIT open-source Panvas Core, Panvas accounts, prepaid Pro passes, read-only expiry guarantees, and Indian governing law."
      aside={<>TERMS OF SERVICE<br />Last updated: November 2026<br />Governing law: India</>}
    >
      <PublicSections sections={sections} />
    </PublicPageShell>
  );
}
