import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NewBusinessForm } from "@/app/(app)/settings/businesses/business-forms";
import { endSession, getCurrentBusiness, requireSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { DEFAULT_TIME_ZONE, listTimeZones } from "@/lib/schedule";

// Signed in, but there is no business this user may open (yet). Admins add
// the first one here; editors and viewers are asked to get access.

export const metadata: Metadata = { title: "Welcome" };

async function logout() {
  "use server";
  await endSession();
  redirect("/login");
}

export default async function WelcomePage() {
  const session = await requireSession();
  if (await getCurrentBusiness()) redirect("/campaigns");
  const canAdd = can(session.role, "settings");

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="mx-auto max-w-4xl">
        <div className="mb-6 flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-indigo-600 text-sm font-bold text-white">I</span>
          <span className="font-semibold text-slate-900">Inflix Marketing</span>
        </div>
        {canAdd ? (
          <div className="rounded-lg border border-slate-200 bg-white p-6">
            <h1 className="text-lg font-semibold text-slate-900">Add your first business</h1>
            <p className="mt-1 mb-6 text-sm text-slate-600">
              Everything in the app - contacts, campaigns, settings - belongs to a business.
            </p>
            <NewBusinessForm zones={listTimeZones()} defaultTimeZone={DEFAULT_TIME_ZONE} showCancel={false} />
          </div>
        ) : (
          <div className="mx-auto max-w-lg rounded-lg border border-slate-200 bg-white p-8 text-center">
            <h1 className="text-lg font-semibold text-slate-900">No business yet</h1>
            <p className="mt-2 text-sm text-slate-600">
              You haven&apos;t been given access to a business yet. Ask an admin to add you to one on Settings &gt; Team.
            </p>
          </div>
        )}
        <form action={logout} className="mt-6 text-center">
          <button type="submit" className="text-sm font-medium text-slate-600 hover:text-slate-900">
            Sign out ({session.email})
          </button>
        </form>
      </div>
    </main>
  );
}
