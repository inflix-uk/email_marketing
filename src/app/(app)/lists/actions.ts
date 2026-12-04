"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/auth";
import { addEmailsToList, createList, deleteList, removeListMember, updateList, type AddEmailsResult } from "@/lib/contacts/mutations";
import { getList } from "@/lib/contacts/queries";
import { listInputSchema, parseEmailList } from "@/lib/contacts/validation";
import { audit } from "@/lib/audit";
import { createApiKey, revokeApiKey } from "@/lib/api/keys";
import { ensureListSignupForm, setListSignupActive } from "@/lib/forms/list-signup";

export interface ListFormState {
  ok?: boolean;
  error?: string;
  fieldErrors?: Partial<Record<"name", string>>;
  /** Echoed back on errors so the form keeps what was typed. */
  values?: { name: string };
}

function revalidateLists(id?: string) {
  revalidatePath("/lists");
  if (id) revalidatePath(`/lists/${id}`);
  revalidatePath("/contacts", "layout");
}

/** The list forms only have a name. */
function parseName(formData: FormData) {
  const values = { name: String(formData.get("name") ?? "") };
  const parsed = listInputSchema.shape.name.safeParse(values.name);
  return parsed.success
    ? { ok: true as const, name: parsed.data, values }
    : { ok: false as const, state: { fieldErrors: { name: parsed.error.issues[0].message }, values } };
}

export async function createListAction(_prev: ListFormState, formData: FormData): Promise<ListFormState> {
  await requirePermission("edit");
  const input = parseName(formData);
  if (!input.ok) return input.state;

  const id = await createList({ name: input.name, description: null });
  revalidateLists();
  redirect(`/lists/${id}`);
}

/** Rename a list. Its stored description (no longer editable) is kept as it is. */
export async function updateListAction(id: string, _prev: ListFormState, formData: FormData): Promise<ListFormState> {
  await requirePermission("edit");
  const input = parseName(formData);
  if (!input.ok) return input.state;

  const current = await getList(id);
  if (!current || !(await updateList(id, { name: input.name, description: current.description ?? null }))) {
    return { error: "This list no longer exists.", values: input.values };
  }
  revalidateLists(id);
  return { ok: true };
}

export async function deleteListAction(id: string): Promise<void> {
  await requirePermission("delete");
  await deleteList(id);
  revalidateLists();
  redirect("/lists");
}

export async function removeMemberAction(listId: string, contactId: string): Promise<void> {
  await requirePermission("edit");
  await removeListMember(listId, contactId);
  revalidateLists(listId);
}

/** Paste-to-add is for quick additions; larger batches belong in the CSV importer. */
const MAX_PASTED_EMAILS = 5000;

export interface AddEmailsState {
  error?: string;
  result?: AddEmailsResult;
  /** Entries that weren't valid addresses (first few). */
  invalid?: string[];
  invalidCount?: number;
  /** Echoed back on errors so the textarea keeps its content. */
  text?: string;
}

export async function addEmailsAction(listId: string, _prev: AddEmailsState, formData: FormData): Promise<AddEmailsState> {
  await requirePermission("edit");
  const text = String(formData.get("emails") ?? "");
  const { emails, invalid } = parseEmailList(text);

  if (emails.length === 0) {
    return {
      error: invalid.length ? "None of those are email addresses." : "Paste at least one email address.",
      invalid: invalid.slice(0, 20),
      invalidCount: invalid.length,
      text,
    };
  }
  if (emails.length > MAX_PASTED_EMAILS) {
    return {
      error: `That's ${emails.length.toLocaleString("en-GB")} addresses. Paste at most ${MAX_PASTED_EMAILS.toLocaleString("en-GB")} at a time, or import a CSV file.`,
      text,
    };
  }
  if (!(await getList(listId))) return { error: "This list no longer exists.", text };

  const result = await addEmailsToList(listId, emails);
  revalidateLists(listId);
  return { result, invalid: invalid.slice(0, 20), invalidCount: invalid.length };
}

// --- Website sign-up ------------------------------------------------------------

/** Create the list's website sign-up form (once). */
export async function connectSignupAction(listId: string): Promise<void> {
  const session = await requirePermission("edit");
  const list = await getList(listId);
  if (!list) redirect("/lists");
  const form = await ensureListSignupForm(list);
  await audit(session, "list.signup_connect", { type: "list", id: list.id, details: { formId: form.id } });
  revalidateLists(list.id);
}

/** Pause or resume website sign-ups for the list. */
export async function setSignupActiveAction(listId: string, formId: string, active: boolean): Promise<void> {
  const session = await requirePermission("edit");
  await setListSignupActive(formId, active);
  await audit(session, active ? "list.signup_resume" : "list.signup_pause", { type: "list", id: listId, details: { formId } });
  revalidateLists(listId);
}

// --- API keys (connect another app, e.g. the Zextons website) -----------------

export interface ApiKeyState {
  /** The new key. Shown once; only its hash is stored. */
  key?: string;
  error?: string;
}

/** Create an API key for adding people to this list from another app. Admins only. */
export async function generateApiKeyAction(listId: string): Promise<ApiKeyState> {
  const session = await requirePermission("settings");
  const list = await getList(listId);
  if (!list) return { error: "This list no longer exists." };
  const { id, key } = await createApiKey(`Website sign-ups - ${list.name}`.slice(0, 100));
  await audit(session, "api_key.create", { type: "list", id: list.id, details: { keyId: id } });
  revalidateLists(list.id);
  return { key };
}

/** Delete an API key: the app using it can no longer add people. Admins only. */
export async function revokeApiKeyAction(listId: string, keyId: string): Promise<void> {
  const session = await requirePermission("settings");
  if (await revokeApiKey(keyId)) {
    await audit(session, "api_key.revoke", { type: "list", id: listId, details: { keyId } });
  }
  revalidateLists(listId);
}
