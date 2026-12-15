"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { globalCollections } from "@/db";
import { audit } from "@/lib/audit";
import {
  endSession,
  getCurrentBusiness,
  inviteTeammate,
  removeTeammate,
  renewInviteLink,
  requirePermission,
  requireSession,
  sendPasswordLinkEmail,
  setTeammateBusinesses,
  setTeammateRole,
  signOutEverywhere,
} from "@/lib/auth";
import { listBusinesses } from "@/lib/businesses";
import { ROLE_LABELS, ROLES } from "@/lib/permissions";
import { getSettings, isDevMailer } from "@/lib/settings";
import { isValidEmail, normalizeEmail } from "@/lib/utils";

const TEAM_PATH = "/settings/team";

/** A "set your password" link, shown once so it can be copied. */
export interface InviteLink {
  url: string;
  email: string;
  /** sent = also emailed; none = no email provider connected; failed = the email could not be sent. */
  emailed: "sent" | "none" | "failed";
}

export interface TeamFormState {
  error?: string;
  fieldErrors?: { email?: string[]; name?: string[]; role?: string[]; businessIds?: string[] };
  link?: InviteLink;
}

/** Email the link when an email provider is connected (in test mode it is only shown on screen). */
async function emailInvite(to: string, url: string): Promise<InviteLink["emailed"]> {
  if (isDevMailer(await getSettings())) return "none";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      sendPasswordLinkEmail(to, url, "invite"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The mail server did not respond within 20 seconds")), 20_000);
      }),
    ]);
    return "sent";
  } catch (err) {
    console.error("[team] could not email the invite:", err instanceof Error ? err.message : err);
    return "failed";
  } finally {
    clearTimeout(timer);
  }
}

const addSchema = z.object({
  email: z.string().trim().max(320, "That email is too long").refine(isValidEmail, "Enter a valid email address").transform(normalizeEmail),
  name: z.string().trim().max(100, "Keep the name under 100 characters"),
  role: z.enum(ROLES, "Choose a role"),
});

export async function addTeammate(_prev: TeamFormState, formData: FormData): Promise<TeamFormState> {
  const session = await requirePermission("team");
  const parsed = addSchema.safeParse({
    email: String(formData.get("email") ?? ""),
    name: String(formData.get("name") ?? ""),
    role: String(formData.get("role") || "editor"),
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  const { email, name, role } = parsed.data;
  // Admins open every business; editors and viewers only the ones ticked.
  const businessIds = await knownBusinessIds(formData.getAll("businessIds"));
  if (role !== "admin" && businessIds.length === 0) {
    return { fieldErrors: { businessIds: ["Choose at least one business they can open."] } };
  }

  const link = await inviteTeammate(email, name || null, role, role === "admin" ? [] : businessIds);
  if (!link) return { fieldErrors: { email: ["This person already has an account."] } };
  await audit(session, "team.invite", { type: "user", details: { email, role, businessIds } });

  revalidatePath(TEAM_PATH);
  return { link: { url: link.url, email, emailed: await emailInvite(email, link.url) } };
}

/** A fresh link for a teammate who hasn't set a password yet. The earlier link stops working. */
export async function newInviteLink(_prev: TeamFormState, formData: FormData): Promise<TeamFormState> {
  const session = await requirePermission("team");
  const id = String(formData.get("id") ?? "");
  const link = await renewInviteLink(id);
  if (!link) {
    revalidatePath(TEAM_PATH);
    return { error: "This person has already set a password (or was removed)." };
  }
  await audit(session, "team.new_link", { type: "user", id, details: { email: link.email } });
  return { link: { url: link.url, email: link.email, emailed: await emailInvite(link.email, link.url) } };
}

/** Second step of "Remove" (the page shows the confirmation first). */
export async function removeTeammateAction(formData: FormData): Promise<void> {
  const session = await requirePermission("team");
  const id = String(formData.get("id") ?? "");
  // Look the email up first: once removed, the log would only have an id nobody can read.
  const { users } = await globalCollections();
  const target = id ? await users.findOne({ _id: id }, { projection: { email: 1 } }) : null;
  const error = await removeTeammate(id, session.email);
  if (!error) await audit(session, "team.remove", { type: "user", id, details: target ? { email: target.email } : null });
  revalidatePath(TEAM_PATH);
  redirect(`${TEAM_PATH}?notice=${error ?? "removed"}`);
}

export interface RoleFormState {
  error?: string;
  message?: string;
}

const ROLE_ERRORS = {
  self: "You can't change your own role.",
  "last-admin": "There must always be at least one admin.",
  gone: "That person was removed.",
} as const;

const roleSchema = z.object({ id: z.string().min(1).max(100), role: z.enum(ROLES, "Choose a role") });

/** Change a teammate's role. Applies on their next click (roles are read from the database). */
export async function changeRoleAction(_prev: RoleFormState, formData: FormData): Promise<RoleFormState> {
  const session = await requirePermission("team");
  const parsed = roleSchema.safeParse({ id: formData.get("id"), role: formData.get("role") });
  if (!parsed.success) return { error: "Choose a role." };
  const { id, role } = parsed.data;

  const result = await setTeammateRole(id, role, session.email);
  revalidatePath(TEAM_PATH);
  if ("error" in result) return { error: ROLE_ERRORS[result.error] };
  if (result.previous === "admin" && role !== "admin") {
    // A former admin had every business: keep at least the one you are working in.
    const { users } = await globalCollections();
    const target = await users.findOne({ _id: id }, { projection: { businessIds: 1 } });
    const current = await getCurrentBusiness();
    if (target && !(target.businessIds ?? []).length && current) await setTeammateBusinesses(id, [current.business.id]);
  }
  if (result.previous !== role) {
    await audit(session, "team.role", { type: "user", id, details: { email: result.email, from: result.previous, to: role } });
  }
  return { message: `Now ${ROLE_LABELS[role].toLowerCase()}.` };
}

/** Sign the current user out on every device, this one included. */
export async function signOutEverywhereAction(): Promise<void> {
  const session = await requireSession();
  await signOutEverywhere(session.email);
  await endSession();
  redirect("/login");
}

/** The ids among `values` that are real businesses (form input is never trusted). */
async function knownBusinessIds(values: FormDataEntryValue[]): Promise<string[]> {
  const wanted = new Set(values.filter((v): v is string => typeof v === "string"));
  return (await listBusinesses()).filter((b) => wanted.has(b.id)).map((b) => b.id);
}

export interface BusinessAccessState {
  error?: string;
  savedAt?: number;
}

/** Which businesses an editor/viewer may open. Applies on their next click. */
export async function changeBusinessesAction(_prev: BusinessAccessState, formData: FormData): Promise<BusinessAccessState> {
  const session = await requirePermission("team");
  const id = String(formData.get("id") ?? "");
  const businessIds = await knownBusinessIds(formData.getAll("businessIds"));
  if (businessIds.length === 0) return { error: "Choose at least one business." };
  const email = await setTeammateBusinesses(id, businessIds);
  revalidatePath(TEAM_PATH);
  if (!email) return { error: "That person was removed." };
  await audit(session, "team.businesses", { type: "user", id, details: { email, businessIds } });
  return { savedAt: Date.now() };
}
