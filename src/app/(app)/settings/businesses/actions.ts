"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { getCurrentBusiness, requirePermission, requireSession, setBusinessCookie } from "@/lib/auth";
import { runWithBusiness } from "@/lib/business-context";
import { businessNameTaken, canOpenBusiness, createBusiness, getBusiness, updateBusiness } from "@/lib/businesses";
import { saveImage } from "@/lib/files/uploads";
import { businessDetailsSchema, businessSenderSchema, limitsSchema, smtpSchema } from "../schemas";

// Businesses: switch between them (anyone, to the ones they may open), add one
// and change who it is (admins: "settings" permission). Its sender, email
// server and limits are edited with the other Settings cards, which always
// work on the current business.

export interface BusinessFormState {
  ok?: string;
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
  savedAt?: number;
}

function fields(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of formData) if (typeof value === "string") out[key] = value;
  return out;
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/** The uploaded logo file, if one was chosen. */
function logoFile(formData: FormData): File | null {
  const file = formData.get("logo");
  return file instanceof File && file.size > 0 ? file : null;
}

/** Store a logo in this business's image library. Returns its id, or an error message. */
async function storeLogo(businessId: string, file: File, uploadedBy: string): Promise<{ id: string } | { error: string }> {
  if (file.size > MAX_LOGO_BYTES) return { error: "The logo is too big - use an image under 2 MB." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await runWithBusiness(businessId, () => saveImage(bytes, file.name || "logo", uploadedBy, { kind: "logo" }));
  return result.ok ? { id: result.image.id } : { error: result.error };
}

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------

/** Work in another business. Goes to its campaigns: the page you were on belongs to the old one. */
export async function switchBusinessAction(formData: FormData): Promise<void> {
  const session = await requireSession();
  const id = String(formData.get("businessId") ?? "");
  const business = id ? await getBusiness(id) : null;
  if (business && canOpenBusiness(session, business.id)) await setBusinessCookie(business.id);
  revalidatePath("/", "layout");
  const next = String(formData.get("next") ?? "");
  redirect(next === "/settings" ? "/settings" : "/campaigns");
}

// ---------------------------------------------------------------------------
// Add a business: everything it needs to send, in one form
// ---------------------------------------------------------------------------

export async function createBusinessAction(_prev: BusinessFormState, formData: FormData): Promise<BusinessFormState> {
  const session = await requirePermission("settings");
  const values = fields(formData);

  const details = businessDetailsSchema.safeParse(values);
  const sender = businessSenderSchema.safeParse(values);
  const smtp = smtpSchema.safeParse(values);
  const limits = limitsSchema.safeParse(values);
  const fieldErrors: Record<string, string[] | undefined> = {};
  const collect = (error: z.ZodError | undefined) => {
    if (error) Object.assign(fieldErrors, z.flattenError(error).fieldErrors);
  };
  collect(details.error);
  collect(sender.error);
  collect(smtp.error);
  collect(limits.error);
  const logo = logoFile(formData);
  if (logo && logo.size > MAX_LOGO_BYTES) fieldErrors.logo = ["The logo is too big - use an image under 2 MB."];
  if (details.success && (await businessNameTaken(details.data.name))) {
    fieldErrors.name = ["You already have a business with this name."];
  }
  if (smtp.success && smtp.data.host && smtp.data.user && !smtp.data.pass) {
    fieldErrors.pass = ["Enter the password"];
  }
  if (!details.success || !sender.success || !smtp.success || !limits.success || Object.keys(fieldErrors).length) {
    return { fieldErrors, error: "Please check the highlighted fields." };
  }

  const { replyTo, ...senderRest } = sender.data;
  const businessId = await createBusiness({
    ...details.data,
    ...senderRest,
    // No sender name given: the business name.
    fromName: senderRest.fromName || details.data.name,
    // A reply-to equal to the From email adds nothing: store it as empty.
    replyTo: replyTo === senderRest.fromEmail ? "" : replyTo,
    smtp: smtp.data,
    ...limits.data,
  });

  let logoNote = "";
  if (logo) {
    const stored = await storeLogo(businessId, logo, session.email);
    if ("id" in stored) await updateBusiness(businessId, { logoFileId: stored.id });
    else logoNote = ` The logo wasn't saved: ${stored.error}`;
  }

  await runWithBusiness(businessId, () =>
    audit(session, "business.create", {
      type: "business",
      id: businessId,
      // Never the email server password.
      details: { name: details.data.name, fromEmail: senderRest.fromEmail, host: smtp.data.host },
    }),
  );

  // Work in the new business straight away.
  await setBusinessCookie(businessId);
  revalidatePath("/", "layout");
  redirect(`/settings?notice=business-created${logoNote ? "&logo=failed" : ""}`);
}

// ---------------------------------------------------------------------------
// Business details of the current business (name, website, logo, time zone)
// ---------------------------------------------------------------------------

export async function saveBusinessDetails(_prev: BusinessFormState, formData: FormData): Promise<BusinessFormState> {
  const session = await requirePermission("settings");
  const current = await getCurrentBusiness();
  if (!current) return { error: "Choose a business first." };
  const businessId = current.business.id;

  const parsed = businessDetailsSchema.safeParse(fields(formData));
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  if (await businessNameTaken(parsed.data.name, businessId)) {
    return { fieldErrors: { name: ["You already have a business with this name."] } };
  }

  let logoFileId: string | null | undefined;
  const logo = logoFile(formData);
  if (logo) {
    const stored = await storeLogo(businessId, logo, session.email);
    if ("error" in stored) return { fieldErrors: { logo: [stored.error] } };
    logoFileId = stored.id;
  } else if (formData.get("removeLogo") === "on") {
    logoFileId = null;
  }

  await updateBusiness(businessId, { ...parsed.data, ...(logoFileId !== undefined ? { logoFileId } : {}) });
  await audit(session, "business.update", { type: "business", id: businessId, details: parsed.data });
  revalidatePath("/", "layout");
  return { ok: "Saved", savedAt: Date.now() };
}
