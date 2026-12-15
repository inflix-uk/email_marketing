import type { ReactNode } from "react";
import { connection } from "next/server";
import { Card } from "@/components/ui/layout";
import { getSettingsFor } from "@/lib/settings";

const DEFAULT_BRAND = "Inflix Marketing";

/** Sender name of the business (null = the first business), rendered per request; never fails the page. */
async function brandName(businessId: string | null): Promise<string> {
  await connection();
  try {
    return (await getSettingsFor(businessId)).fromName.trim() || DEFAULT_BRAND;
  } catch {
    return DEFAULT_BRAND;
  }
}

/** Standalone centered card for the public unsubscribe pages (no app chrome). */
export async function UnsubscribeCard({
  title,
  children,
  businessId = null,
}: {
  title: ReactNode;
  children: ReactNode;
  /** The business the email came from (its sender name is shown). */
  businessId?: string | null;
}) {
  const brand = await brandName(businessId);
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md">
        <p className="mb-4 text-center text-sm font-medium text-slate-500">{brand}</p>
        <Card className="p-6 sm:p-8">
          <h1 className="text-lg font-semibold text-slate-900">{title}</h1>
          <div className="mt-3 space-y-4 text-sm leading-6 text-slate-600">{children}</div>
        </Card>
      </div>
    </main>
  );
}
