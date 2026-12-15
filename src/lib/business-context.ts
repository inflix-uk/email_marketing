import { AsyncLocalStorage } from "node:async_hooks";

// Which business the current code works for. Every business is a separate
// workspace (own contacts, lists, templates, campaigns, reports, sender and
// email server), and `collections()` in src/db scopes every query to it.
//
// - Worker, public links (tracking, unsubscribe, sign-up forms, webhooks, API):
//   run the work inside `runWithBusiness(id, fn)` after looking up which
//   business the send / form / key belongs to.
// - Signed-in pages and server actions: nothing to do. lib/auth.ts registers a
//   resolver that picks the business from the "business" cookie (checked
//   against what the user may access).
//
// Shared with the worker: no Next.js imports here.

const storage = new AsyncLocalStorage<{ businessId: string }>();

type Resolver = () => Promise<string>;

const globalForBusiness = globalThis as unknown as { businessResolver?: Resolver };

/** Thrown when code that reads business data runs without a business. */
export class NoBusinessError extends Error {
  constructor(message = "No business selected.") {
    super(message);
    this.name = "NoBusinessError";
  }
}

/** Run `fn` for this business (everything it awaits sees the same business). */
export function runWithBusiness<T>(businessId: string, fn: () => T): T {
  if (!businessId) throw new NoBusinessError("runWithBusiness needs a business id.");
  return storage.run({ businessId }, fn);
}

/**
 * Run `fn` with an empty business that is filled in later with
 * fillBusiness() (the public API knows the business only once the key is
 * checked). Until then nothing can read business data - not even through the
 * signed-in user's cookie.
 */
export function runWithBusinessToBeSet<T>(fn: () => T): T {
  return storage.run({ businessId: "" }, fn);
}

/** Fill in the business of the surrounding runWithBusinessToBeSet(). */
export function fillBusiness(businessId: string): void {
  const store = storage.getStore();
  if (!store) throw new NoBusinessError("fillBusiness() must run inside runWithBusinessToBeSet().");
  if (store.businessId && store.businessId !== businessId) throw new NoBusinessError("The business was already set.");
  store.businessId = businessId;
}

/** A function that runs `fn` later for the business current now (for `after()` callbacks and timers). */
export function bindBusiness<T>(businessId: string, fn: () => T): () => T {
  return () => runWithBusiness(businessId, fn);
}

/** Set by lib/auth.ts in the web app: the signed-in user's chosen business. */
export function registerBusinessResolver(resolver: Resolver): void {
  globalForBusiness.businessResolver = resolver;
}

/** The business set with runWithBusiness, if any (never asks the resolver). */
export function explicitBusinessId(): string | null {
  return storage.getStore()?.businessId || null;
}

/** The current business. Throws NoBusinessError when there is none. */
export async function currentBusinessId(): Promise<string> {
  const store = storage.getStore();
  if (store) {
    if (store.businessId) return store.businessId;
    // Inside runWithBusinessToBeSet() before fillBusiness(): never fall back to a cookie.
    throw new NoBusinessError();
  }
  const resolver = globalForBusiness.businessResolver;
  if (!resolver) throw new NoBusinessError();
  return resolver();
}

/** The current business, or null when there is none (no session, worker outside a business...). */
export async function currentBusinessIdOrNull(): Promise<string | null> {
  try {
    return await currentBusinessId();
  } catch (err) {
    if (err instanceof NoBusinessError) return null;
    throw err; // database errors and the like must not quietly pick another business
  }
}
