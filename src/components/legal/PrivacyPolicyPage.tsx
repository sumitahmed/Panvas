import { Link } from 'wouter';
import { PublicPageShell, PublicSections, type PublicSectionItem } from '@/components/marketing/PublicPageShell';
import { PANVAS_RELEASE } from '@/components/marketing/releaseMetadata';

const sections: readonly PublicSectionItem[] = [
  ['01', 'Local workspace data', <>
    <p>On Windows desktop, Panvas stores your authoritative workspace in a local filesystem directory. On the web, workspace data lives in origin-scoped IndexedDB. Your notes, drawings, canvases, and imported PDFs stay on your device and do not upload to a Panvas cloud store during normal work.</p>
    <p>Exported backups and documents remain under your direct control.</p>
  </>],
  ['02', 'Panvas accounts & entitlement leases', <p>Local use does not require an account. When you sign in (email/password or Google OAuth via Supabase Auth), Panvas processes your email address, user ID, and signed Pro entitlement metadata (trial timestamps, pass expiry, and lease signature) strictly to verify access and prevent replay abuse.</p>],
  ['03', 'Payments & receipts', <p>INR Pro passes are processed by <strong>Razorpay</strong>; international passes are processed via <strong>Buy Me a Coffee</strong>. Panvas never receives or stores your card number, CVV, bank login, or UPI PIN. We retain only merchant order/payment IDs, receipt references submitted by you, currency, amount, and pass activation state for support, accounting, and fraud prevention.</p>],
  ['04', 'Optional Google Drive sync & analytics', <>
    <p>When you connect optional Google Drive Sync, Panvas uses only the limited <code>drive.file</code> scope (access tokens stay in memory on web and in OS-protected storage on desktop). Workspace analytics are disabled by default; telemetry initializes only when explicit analytics and marketing build flags are enabled, without automatic click or pageview capture.</p>
  </>],
  ['05', 'Your rights & data deletion', <p>You can sign out anytime, export/delete local files from your device, or revoke Google Drive permissions in your Google Account. To delete your Supabase authentication and entitlement records, email <a href={PANVAS_RELEASE.project.creatorEmailUrl}>{PANVAS_RELEASE.project.creatorEmail}</a> from your registered email address, or review <Link href="/contact">Contact</Link> and <Link href="/terms">Terms</Link>.</p>],
];

export function PrivacyPolicyPage() {
  return (
    <PublicPageShell
      label="Trust / Privacy"
      title="Your workspace starts local."
      intro="How Panvas handles local files, optional Panvas accounts, signed Pro entitlements, payment metadata, and Google Drive sync."
      aside={<>PRIVACY NOTICE<br />Last updated: November 2026<br />Local-first storage</>}
    >
      <PublicSections sections={sections} />
    </PublicPageShell>
  );
}
