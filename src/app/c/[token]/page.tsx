import type { Metadata } from "next";
import { headers } from "next/headers";
import { after } from "next/server";
import { Alert } from "@/components/ui/form";
import { bindBusiness, runWithBusiness } from "@/lib/business-context";
import { businessOfContact } from "@/lib/businesses";
import { confirmSubscription, type ConfirmResult } from "@/lib/forms/signup";
import { verifyConfirmToken } from "@/lib/forms/tokens";
import { getLinkContext } from "@/lib/tokens";
import { clientIp } from "@/lib/rate-limit";
import { PublicCard } from "../../f/public-card";

// Public page behind the "Confirm subscription" button of the double opt-in
// email (see src/proxy.ts). The signed token is the authorisation. Opening the
// link confirms; opening it again changes nothing.

export const metadata: Metadata = {
  title: { absolute: "Confirm subscription" },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

async function confirm(token: string): Promise<(ConfirmResult & { businessId: string | null }) | null> {
  try {
    const ip = clientIp(await headers());
    // Public link: the contact in the (signed) token says which business it is.
    const parsed = verifyConfirmToken(await getLinkContext(), token);
    const businessId = parsed ? await businessOfContact(parsed.contactId) : null;
    if (!businessId) return { status: "invalid", followUp: async () => {}, businessId: null };
    const result = await runWithBusiness(businessId, () => confirmSubscription(token, ip === "unknown" ? null : ip));
    return { ...result, followUp: bindBusiness(businessId, result.followUp), businessId };
  } catch (err) {
    // Database not configured / unreachable.
    console.error("[forms] confirmation failed", err);
    return null;
  }
}

export default async function ConfirmPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const result = await confirm(token);

  if (!result) {
    return (
      <PublicCard title="Temporarily unavailable" businessId={null}>
        <p>We can&apos;t confirm subscriptions right now. Please try the link again in a few minutes.</p>
      </PublicCard>
    );
  }

  // Automations (welcome emails) start after the page was sent.
  after(result.followUp);

  if (result.status === "confirmed" || result.status === "already") {
    return (
      <PublicCard title="Subscription confirmed" businessId={result.businessId}>
        <Alert tone="success">{result.form?.successMessage ?? "Thanks - your subscription is confirmed."}</Alert>
      </PublicCard>
    );
  }

  if (result.status === "expired") {
    return (
      <PublicCard title="This link has expired" businessId={result.businessId}>
        <p>Please sign up again to get a new confirmation email.</p>
      </PublicCard>
    );
  }

  return (
    <PublicCard title="Invalid link" businessId={result.businessId}>
      <p>This confirmation link doesn&apos;t work. Please use the button in the most recent email we sent you.</p>
    </PublicCard>
  );
}
