import { Link } from 'wouter';
import { PublicPageShell, PublicSections, type PublicSectionItem } from '@/components/marketing/PublicPageShell';
import { PANVAS_RELEASE } from '@/components/marketing/releaseMetadata';

const sections: readonly PublicSectionItem[] = [
  ['01', 'Try before you buy', <p>Panvas Core is free forever. Every signed-in Panvas account also includes a <strong>2-hour free Pro trial</strong> so you can evaluate Pro workflows directly on your own notebooks and PDFs before purchasing a pass.</p>],
  ['02', 'Prepaid passes & cancellations', <p>Panvas Pro passes (India Razorpay: ₹200 for 30 days or ₹2,000 for 365 days; International Buy Me a Coffee: $3 for 30 days or $25 for 365 days) are one-time prepaid passes with no recurring auto-debit. You do not need to cancel anything to stop future charges — simply let the pass expire. Existing local files remain readable.</p>],
  ['03', '7-day refund eligibility', <>
    <p>Full refunds are approved within <strong>7 calendar days</strong> of purchase in any of these cases:</p>
    <ul>
      <li>Duplicate payment or accidental double charge for the same pass.</li>
      <li>Captured payment whose Pro entitlement failed to activate after support verification.</li>
      <li>A reproducible, unresolved technical defect preventing Pro pass activation on a supported platform.</li>
    </ul>
    <p>Refund requests outside the 7-day window, or after substantial Pro usage where the service operates as described, are generally not refundable.</p>
  </>],
  ['04', 'How to request a refund & timeline', <>
    <p>Email <a href={PANVAS_RELEASE.project.creatorEmailUrl}>{PANVAS_RELEASE.project.creatorEmail}</a> with your registered Panvas email address, Razorpay Payment/Order ID (or Buy Me a Coffee receipt reference), and reason for the request.</p>
    <p>Approved India (Razorpay) refunds are initiated promptly and settle back to your original payment source within <strong>5–7 business days</strong> depending on your bank or UPI provider. See also <Link href="/delivery">Delivery Policy</Link> and <Link href="/contact">Contact</Link>.</p>
  </>],
];

export function RefundPolicyPage() {
  return (
    <PublicPageShell
      label="Trust / Refunds"
      title="Cancellations & Refunds."
      intro="Clear prepaid pass terms, 7-day refund eligibility, and settlement timelines for Panvas Pro purchases."
      aside={<>POLICY NOTICE<br />Last updated: November 2026<br />Prepaid passes · 7-day window</>}
    >
      <PublicSections sections={sections} />
    </PublicPageShell>
  );
}
