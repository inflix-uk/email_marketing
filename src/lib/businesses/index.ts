import { globalCollections, newBusinessDefaults } from "@/db";
import { fromDoc, newId, type Business, type BusinessDoc } from "@/db/schema";
import { runWithBusiness } from "@/lib/business-context";
import { invalidateSettingsCache } from "@/lib/settings";
import type { Role } from "@/lib/permissions";

// Businesses (Settings > Businesses). Each one is a separate workspace: its
// data carries its `businessId` (see src/db/index.ts) and it has its own
// sender, email server and limits. Admins can open every business; editors
// and viewers only the ones ticked for them on Settings > Team.
// Shared with the worker, so no Next.js imports here.

/** Who may open which business. */
export interface BusinessAccess {
  role: Role;
  /** users.businessIds (ignored for admins). */
  businessIds?: string[] | null;
}

/** Pure: may this user open this business? */
export function canOpenBusiness(access: BusinessAccess, businessId: string): boolean {
  return access.role === "admin" || (access.businessIds ?? []).includes(businessId);
}

/** Every business, oldest first. */
export async function listBusinesses(): Promise<Business[]> {
  const { businesses } = await globalCollections();
  const docs = await businesses.find({}).sort({ createdAt: 1, _id: 1 }).toArray();
  return docs.map(fromDoc);
}

/** The businesses this user may open, oldest first. */
export async function businessesFor(access: BusinessAccess): Promise<Business[]> {
  const all = await listBusinesses();
  return all.filter((b) => canOpenBusiness(access, b.id));
}

export async function getBusiness(id: string): Promise<Business | null> {
  const { businesses } = await globalCollections();
  const doc = await businesses.findOne({ _id: id });
  return doc ? fromDoc(doc) : null;
}

/** What a business form saves (everything but ids and dates). Missing fields keep their defaults / current values. */
export type BusinessInput = Partial<Omit<BusinessDoc, "_id" | "createdAt" | "updatedAt" | "smtp">> & {
  smtp?: Partial<BusinessDoc["smtp"]>;
};

/** Create a business. Returns its id. */
export async function createBusiness(input: BusinessInput & { name: string }): Promise<string> {
  const { businesses } = await globalCollections();
  const now = new Date();
  const defaults = newBusinessDefaults();
  const { smtp, ...rest } = input;
  const doc: BusinessDoc = {
    _id: newId(),
    ...defaults,
    ...stripUndefined(rest),
    name: input.name.trim(),
    smtp: { ...defaults.smtp, ...stripUndefined(smtp ?? {}) },
    createdAt: now,
    updatedAt: now,
  };
  await businesses.insertOne(doc);
  invalidateSettingsCache();
  return doc._id;
}

/** Change a business. `smtp.pass` left out (or empty) keeps the saved password. Returns false when it doesn't exist. */
export async function updateBusiness(id: string, input: BusinessInput): Promise<boolean> {
  const { businesses } = await globalCollections();
  const { smtp, ...rest } = input;
  const $set: Record<string, unknown> = { updatedAt: new Date() };
  for (const [key, value] of Object.entries(rest)) if (value !== undefined) $set[key] = key === "name" ? String(value).trim() : value;
  for (const [key, value] of Object.entries(smtp ?? {})) {
    if (value === undefined || (key === "pass" && value === "")) continue;
    $set[`smtp.${key}`] = value;
  }
  const result = await businesses.updateOne({ _id: id }, { $set });
  invalidateSettingsCache();
  return result.matchedCount > 0;
}

/** Is another business already called this? (case-insensitive) */
export async function businessNameTaken(name: string, exceptId?: string): Promise<boolean> {
  const all = await listBusinesses();
  const wanted = name.trim().toLowerCase();
  return all.some((b) => b.id !== exceptId && b.name.trim().toLowerCase() === wanted);
}

/** Ids of every business, oldest first (worker). */
export async function allBusinessIds(): Promise<string[]> {
  const { businesses } = await globalCollections();
  const docs = await businesses.find({}, { projection: { _id: 1 } }).sort({ createdAt: 1, _id: 1 }).toArray();
  return docs.map((d) => d._id);
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// --- Which business does a public link belong to? -----------------------------
// Public routes (tracking, unsubscribe, sign-up forms, confirmation links) have
// no signed-in user: they look the business up from the id in the link, then
// do the work inside runWithBusiness(). Null = unknown id.

export async function businessOfSend(sendId: string): Promise<string | null> {
  if (!sendId) return null;
  const { sends } = await globalCollections();
  return (await sends.findOne({ _id: sendId }, { projection: { businessId: 1 } }))?.businessId ?? null;
}

export async function businessOfForm(formId: string): Promise<string | null> {
  if (!formId) return null;
  const { forms } = await globalCollections();
  return (await forms.findOne({ _id: formId }, { projection: { businessId: 1 } }))?.businessId ?? null;
}

export async function businessOfContact(contactId: string): Promise<string | null> {
  if (!contactId) return null;
  const { contacts } = await globalCollections();
  return (await contacts.findOne({ _id: contactId }, { projection: { businessId: 1 } }))?.businessId ?? null;
}

/** Run `fn` in the business of this send; null when the send is unknown. */
export async function inBusinessOfSend<T>(sendId: string, fn: () => Promise<T>): Promise<T | null> {
  const businessId = await businessOfSend(sendId);
  return businessId ? runWithBusiness(businessId, fn) : null;
}
