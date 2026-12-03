import { Link } from 'wouter';
import { PublicPageShell, PublicSections, type PublicSectionItem } from '@/components/marketing/PublicPageShell';
import { PANVAS_RELEASE } from '@/components/marketing/releaseMetadata';

const sections: readonly PublicSectionItem[] = [
  ['01', '100% digital licence delivery', <p>Panvas Pro is a digital software entitlement tied to your Panvas account. No physical media or hardware is shipped, and zero shipping or courier fees apply.</p>],
  ['02', 'Instant activation (India / Razorpay)', <p>For INR orders completed via Razorpay (UPI, Cards, Netbanking, Wallets), webhook verification updates your account entitlement and issues a signed offline-capable Pro lease <strong>instantly</strong> (typically within a few seconds of payment confirmation).</p>],
  ['03', 'Manual activation (Outside India / Buy Me a Coffee)', <p>For USD contributions via <a href={PANVAS_RELEASE.project.supportUrl} target="_blank" rel="noopener noreferrer">Buy Me a Coffee</a> ($3 for 30 days or $25 for 365 days), use the same email as your Panvas account and submit the receipt details under <strong>Settings → Account</strong>. Verification and Pro pass activation are completed within <strong>24 hours</strong>.</p>],
  ['04', 'If activation is delayed', <p>First open <strong>Settings → Account</strong> and refresh your entitlement status. If a captured Razorpay order is not active within <strong>15 minutes</strong>, or a submitted Buy Me a Coffee receipt is pending beyond <strong>24 hours</strong>, email <a href={PANVAS_RELEASE.project.creatorEmailUrl}>{PANVAS_RELEASE.project.creatorEmail}</a> with your account email and payment/receipt ID. See <Link href="/refund">Refund Policy</Link> for coverage details.</p>],
];

export function DeliveryPolicyPage() {
  return (
    <PublicPageShell
      label="Trust / Delivery"
      title="Digital Delivery."
      intro="How Panvas Pro passes are delivered digitally after India (Razorpay) and international (Buy Me a Coffee) checkout."
      aside={<>DIGITAL ENTITLEMENT<br />Last updated: November 2026<br />Zero physical shipping</>}
    >
      <PublicSections sections={sections} />
    </PublicPageShell>
  );
}
