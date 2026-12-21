import { MongoClient, type AnyBulkWriteOperation, type Collection, type Db, type Document } from "mongodb";
import { currentBusinessId } from "@/lib/business-context";
import { getMongoUri } from "@/lib/config";
import type { SettingsDoc } from "@/lib/settings";
import type {
  ApiKeyDoc,
  AuditLogDoc,
  BusinessDoc,
  AutomationDoc,
  CampaignDoc,
  ClickDoc,
  ContactDoc,
  EnrollmentDoc,
  FormDoc,
  ListDoc,
  MediaFolderDoc,
  OpenDoc,
  RateLimitDoc,
  ReportDoc,
  SegmentDoc,
  SendDoc,
  TemplateDoc,
  TestSendDoc,
  UserDoc,
} from "./schema";

// Shared by the Next.js server and the background worker (src/worker), so
// this module must not import "server-only" or anything Next-specific.

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super("The database is not configured yet - open /setup to connect MongoDB.");
  }
}

interface Connection {
  uri: string;
  client: MongoClient;
  ready: Promise<Db>;
}

const globalForMongo = globalThis as unknown as { mongo?: Connection };

/** Database name from the URI path, e.g. ...mongodb.net/marketing?... */
export function databaseNameFromUri(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/.exec(uri);
  return match?.[1] ? decodeURIComponent(match[1]) : "inflix_marketing";
}

export async function getDb(): Promise<Db> {
  const uri = getMongoUri();
  if (!uri) throw new DatabaseNotConfiguredError();

  const current = globalForMongo.mongo;
  if (current && current.uri === uri) return current.ready;
  if (current) void current.client.close().catch(() => {});

  const client = new MongoClient(uri, { appName: "inflix-marketing", serverSelectionTimeoutMS: 10_000 });
  const ready = client.connect().then(async (c) => {
    const db = c.db(databaseNameFromUri(uri));
    await ensureIndexes(db);
    await migrateToBusinesses(db);
    return db;
  });
  const connection: Connection = { uri, client, ready };
  globalForMongo.mongo = connection;
  // Don't cache a failed connection: the next call retries.
  ready.catch(() => {
    if (globalForMongo.mongo === connection) globalForMongo.mongo = undefined;
    void client.close().catch(() => {});
  });
  return ready;
}

// ---------------------------------------------------------------------------
// Collections
//
// Business data (contacts, lists, templates, campaigns, sends, ...) belongs to
// one business. `collections()` returns those collections scoped to the
// current business (src/lib/business-context.ts): every filter gets
// `businessId`, every inserted document gets it, every aggregation starts
// with a $match on it. So existing code can't see or change another
// business's data, and it fails loudly when no business is selected.
//
// `globalCollections()` is unscoped: users, settings, businesses, rate limits,
// the activity log, and cross-business lookups (worker, public links).
// ---------------------------------------------------------------------------

/** Collection key -> MongoDB collection name of every per-business collection. */
export const BUSINESS_COLLECTIONS = {
  contacts: "contacts",
  lists: "lists",
  templates: "templates",
  testSends: "test_sends",
  campaigns: "campaigns",
  sends: "sends",
  clicks: "clicks",
  opens: "opens",
  segments: "segments",
  forms: "forms",
  automations: "automations",
  enrollments: "enrollments",
  apiKeys: "apiKeys",
  reports: "reports",
  mediaFolders: "media_folders",
} as const;

function businessTyped(db: Db) {
  return {
    contacts: db.collection<ContactDoc>("contacts"),
    lists: db.collection<ListDoc>("lists"),
    templates: db.collection<TemplateDoc>("templates"),
    testSends: db.collection<TestSendDoc>("test_sends"),
    campaigns: db.collection<CampaignDoc>("campaigns"),
    sends: db.collection<SendDoc>("sends"),
    clicks: db.collection<ClickDoc>("clicks"),
    opens: db.collection<OpenDoc>("opens"),
    segments: db.collection<SegmentDoc>("segments"),
    forms: db.collection<FormDoc>("forms"),
    automations: db.collection<AutomationDoc>("automations"),
    enrollments: db.collection<EnrollmentDoc>("enrollments"),
    apiKeys: db.collection<ApiKeyDoc>("apiKeys"),
    reports: db.collection<ReportDoc>("reports"),
    mediaFolders: db.collection<MediaFolderDoc>("media_folders"),
  };
}

function sharedTyped(db: Db) {
  return {
    users: db.collection<UserDoc>("users"),
    settings: db.collection<SettingsDoc>("settings"),
    businesses: db.collection<BusinessDoc>("businesses"),
    rateLimits: db.collection<RateLimitDoc>("rateLimits"),
    auditLog: db.collection<AuditLogDoc>("audit_log"),
  };
}

/**
 * Business data scoped to the current business, plus the shared collections.
 * Usage: `const { contacts } = await collections();`
 * Throws NoBusinessError when no business is selected.
 */
export async function collections() {
  const db = await getDb();
  return { ...scopedCollections(db, await currentBusinessId()), ...sharedTyped(db) };
}

/** Like collections(), for an explicit business (worker, scripts). */
export async function collectionsFor(businessId: string) {
  const db = await getDb();
  return { ...scopedCollections(db, businessId), ...sharedTyped(db) };
}

/** Every collection, NOT scoped to a business. Only for shared data and cross-business lookups. */
export async function globalCollections() {
  const db = await getDb();
  return { ...businessTyped(db), ...sharedTyped(db) };
}

export type Collections = Awaited<ReturnType<typeof collections>>;

function scopedCollections(db: Db, businessId: string): ReturnType<typeof businessTyped> {
  if (!businessId) throw new Error("A business id is required.");
  const raw = businessTyped(db);
  const out = {} as Record<string, unknown>;
  for (const [key, collection] of Object.entries(raw)) out[key] = scopeCollection(collection as unknown as Collection<Document>, businessId);
  return out as ReturnType<typeof businessTyped>;
}

/** `filter` limited to one business (its own businessId always wins). */
export function withBusiness<F extends object>(filter: F | undefined, businessId: string): F & { businessId: string } {
  return { ...(filter ?? ({} as F)), businessId };
}

function scopeBulkOp(op: AnyBulkWriteOperation<Document>, businessId: string): AnyBulkWriteOperation<Document> {
  if ("insertOne" in op) return { insertOne: { ...op.insertOne, document: { ...op.insertOne.document, businessId } } };
  if ("updateOne" in op || "updateMany" in op) {
    const update = "updateOne" in op ? op.updateOne.update : op.updateMany.update;
    if (updateTouchesBusiness(update)) throw new Error("A bulk update may not change businessId.");
  }
  if ("updateOne" in op) return { updateOne: { ...op.updateOne, filter: withBusiness(op.updateOne.filter, businessId) } };
  if ("updateMany" in op) return { updateMany: { ...op.updateMany, filter: withBusiness(op.updateMany.filter, businessId) } };
  if ("deleteOne" in op) return { deleteOne: { ...op.deleteOne, filter: withBusiness(op.deleteOne.filter, businessId) } };
  if ("deleteMany" in op) return { deleteMany: { ...op.deleteMany, filter: withBusiness(op.deleteMany.filter, businessId) } };
  if ("replaceOne" in op) {
    return {
      replaceOne: {
        ...op.replaceOne,
        filter: withBusiness(op.replaceOne.filter, businessId),
        replacement: { ...op.replaceOne.replacement, businessId },
      },
    };
  }
  throw new Error("Unsupported bulk operation on a business collection.");
}

/** Methods that read or write documents with a filter as their first argument. */
const FILTER_FIRST = new Set([
  "find",
  "findOne",
  "countDocuments",
  "updateOne",
  "updateMany",
  "deleteOne",
  "deleteMany",
  "findOneAndUpdate",
  "findOneAndDelete",
]);

/** Of those, the ones whose second argument is an update. */
const UPDATES = new Set(["updateOne", "updateMany", "findOneAndUpdate"]);

/** Methods that are safe without scoping (indexes, names). */
const PASS_THROUGH = new Set([
  "collectionName",
  "dbName",
  "namespace",
  "createIndex",
  "createIndexes",
  "indexes",
  "indexExists",
  "listIndexes",
  "readConcern",
  "readPreference",
  "writeConcern",
  "bsonOptions",
  "hint",
]);

/**
 * A view of `collection` that only sees and writes this business's documents.
 * Anything not handled here throws, so an unscoped read can never slip through.
 */
function scopeCollection<T extends Document>(collection: Collection<T>, businessId: string): Collection<T> {
  return new Proxy(collection, {
    get(target, prop, receiver) {
      if (typeof prop !== "string") return Reflect.get(target, prop, receiver);
      const call = (target as unknown as Record<string, (...args: unknown[]) => unknown>)[prop];
      if (FILTER_FIRST.has(prop)) {
        return (filter: object | undefined, ...rest: unknown[]) => {
          if (UPDATES.has(prop) && updateTouchesBusiness(rest[0])) {
            throw new Error(`${collection.collectionName}.${prop}() may not change businessId.`);
          }
          return call.call(target, withBusiness(filter, businessId), ...rest);
        };
      }
      switch (prop) {
        case "insertOne":
          return (doc: object, ...rest: unknown[]) => call.call(target, { ...doc, businessId }, ...rest);
        case "insertMany":
          return (docs: object[], ...rest: unknown[]) => call.call(target, docs.map((d) => ({ ...d, businessId })), ...rest);
        case "distinct":
          return (key: string, filter?: object, ...rest: unknown[]) => call.call(target, key, withBusiness(filter, businessId), ...rest);
        case "aggregate":
          return (pipeline: Document[] = [], ...rest: unknown[]) =>
            call.call(target, [{ $match: { businessId } }, ...pipeline], ...rest);
        case "bulkWrite":
          return (ops: AnyBulkWriteOperation<Document>[], ...rest: unknown[]) =>
            call.call(target, ops.map((op) => scopeBulkOp(op, businessId)), ...rest);
      }
      if (PASS_THROUGH.has(prop)) {
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
      throw new Error(`${collection.collectionName}.${prop}() is not available on a business-scoped collection.`);
    },
  });
}

async function ensureIndexes(db: Db): Promise<void> {
  // One address may be a contact in several businesses: unique per business.
  // (Before businesses existed the email alone was unique.)
  await db
    .collection("contacts")
    .dropIndex("email_1")
    .catch(() => {}); // already gone, or the collection doesn't exist yet
  await Promise.all([
    db.collection("businesses").createIndexes([{ key: { createdAt: 1 } }]),
    // Every per-business collection is read by business first.
    ...Object.values(BUSINESS_COLLECTIONS).map((name) =>
      db.collection(name).createIndexes([{ key: { businessId: 1, createdAt: -1 } }]),
    ),
    db.collection("campaigns").createIndexes([
      { key: { businessId: 1, status: 1, scheduledAt: 1 } },
      { key: { businessId: 1, archivedAt: 1, status: 1, updatedAt: -1 } },
    ]),
    db.collection("sends").createIndexes([
      { key: { businessId: 1, status: 1, nextAttemptAt: 1 } },
      { key: { businessId: 1, sentAt: 1 } },
    ]),
    db.collection("contacts").createIndexes([
      { key: { businessId: 1, email: 1 }, unique: true },
      { key: { businessId: 1, listIds: 1, status: 1 } },
    ]),
  ]);
  await Promise.all([
    db.collection("contacts").createIndexes([
      { key: { status: 1 } },
      { key: { createdAt: -1 } },
      { key: { tags: 1 } },
      { key: { lastOpenedAt: -1 }, sparse: true },
      { key: { lastClickedAt: -1 }, sparse: true },
    ]),
    db.collection("lists").createIndexes([{ key: { createdAt: -1 } }]),
    db.collection("templates").createIndexes([{ key: { updatedAt: -1 } }]),
    db.collection("test_sends").createIndexes([{ key: { templateId: 1, createdAt: -1 } }]),
    db.collection("campaigns").createIndexes([
      { key: { status: 1, scheduledAt: 1 } },
      { key: { updatedAt: -1 } },
      { key: { archivedAt: 1, status: 1, updatedAt: -1 } },
      // Campaign types: runs of an RSS series / a resend, and the worker's due checks.
      { key: { parentId: 1, createdAt: -1 }, sparse: true },
      { key: { type: 1, status: 1 }, sparse: true },
    ]),
    db.collection("sends").createIndexes([
      { key: { campaignId: 1, contactId: 1 }, unique: true },
      { key: { status: 1, nextAttemptAt: 1 } },
      { key: { campaignId: 1, status: 1 } },
      { key: { contactId: 1 } },
      { key: { status: 1, automationId: 1, nextRunAt: 1 } },
    ]),
    db.collection("clicks").createIndexes([{ key: { campaignId: 1 } }, { key: { sendId: 1 } }]),
    db.collection("opens").createIndexes([{ key: { campaignId: 1, createdAt: 1 } }, { key: { sendId: 1 } }]),
    db.collection("users").createIndexes([{ key: { email: 1 }, unique: true }, { key: { resetTokenHash: 1 }, sparse: true }]),
    db.collection("sends").createIndexes([{ key: { email: 1, sentAt: -1 } }, { key: { sentAt: 1 } }, { key: { messageId: 1 }, sparse: true }]),
    db.collection("enrollments").createIndexes([
      { key: { automationId: 1, contactId: 1 }, unique: true },
      { key: { status: 1, nextRunAt: 1 } },
      { key: { contactId: 1 } },
    ]),
    db.collection("automations").createIndexes([{ key: { status: 1 } }]),
    db.collection("apiKeys").createIndexes([{ key: { keyHash: 1 }, unique: true }]),
    db.collection("rateLimits").createIndexes([{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }]),
    db.collection("reports").createIndexes([{ key: { ownerId: 1, name: 1 } }]),
    db.collection("campaigns").createIndexes([{ key: { startedAt: -1 } }]),
    db.collection("audit_log").createIndexes([{ key: { createdAt: -1 } }]),
    // Folder names are unique among siblings (case-insensitive via nameKey).
    db.collection("media_folders").createIndexes([{ key: { businessId: 1, parentId: 1, nameKey: 1 }, unique: true }]),
  ]);
}

/** Try a connection string without saving it (used by the setup screen). */
export async function testMongoUri(uri: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8_000, connectTimeoutMS: 8_000 });
  try {
    await client.connect();
    await client.db(databaseNameFromUri(uri)).command({ ping: 1 });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await client.close().catch(() => {});
  }
}

/** Close the shared connection (worker shutdown, scripts). */
export async function closeDb(): Promise<void> {
  const current = globalForMongo.mongo;
  globalForMongo.mongo = undefined;
  if (current) await current.client.close().catch(() => {});
}

/** True when a Mongo duplicate-key error (E11000) was thrown. */
export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: number }).code === 11000;
}

// ---------------------------------------------------------------------------
// Moving a single-business install to businesses (runs once, on connect)
// ---------------------------------------------------------------------------

/** Id of the business made from an install that existed before businesses (fixed, so web + worker can't make two). */
export const FIRST_BUSINESS_ID = "b0000000-0000-4000-8000-000000000001";

/** Business defaults: what a new business starts with. */
export function newBusinessDefaults(): Omit<BusinessDoc, "_id" | "name" | "createdAt" | "updatedAt"> {
  return {
    website: null,
    logoFileId: null,
    fromName: "",
    fromEmail: "",
    replyTo: "",
    companyAddress: "",
    unsubscribeFooter: true,
    timeZone: "Europe/London",
    sendRatePerSecond: 5,
    dailySendLimit: 0,
    bouncePauseRate: 8,
    smtp: { host: "", port: 587, secure: false, user: "", pass: "" },
  };
}

/** The first business of an older install, from its single settings document. Pure. */
export function businessFromLegacySettings(doc: SettingsDoc | null, now: Date): BusinessDoc {
  const d = newBusinessDefaults();
  const pick = <T>(value: T | undefined, fallback: T): T => (value === undefined || value === null ? fallback : value);
  const name = doc?.fromName?.trim() || "My business";
  return {
    _id: FIRST_BUSINESS_ID,
    name,
    website: null,
    logoFileId: null,
    fromName: pick(doc?.fromName, d.fromName),
    fromEmail: pick(doc?.fromEmail, d.fromEmail),
    replyTo: pick(doc?.replyTo, d.replyTo),
    companyAddress: pick(doc?.companyAddress, d.companyAddress),
    unsubscribeFooter: pick(doc?.unsubscribeFooter, d.unsubscribeFooter),
    timeZone: d.timeZone,
    sendRatePerSecond: pick(doc?.sendRatePerSecond, d.sendRatePerSecond),
    dailySendLimit: pick(doc?.dailySendLimit, d.dailySendLimit),
    bouncePauseRate: pick(doc?.bouncePauseRate, d.bouncePauseRate),
    smtp: { ...d.smtp, ...Object.fromEntries(Object.entries(doc?.smtp ?? {}).filter(([, v]) => v !== undefined)) },
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * An install from before businesses: make its first business from the old
 * settings, give every existing document that business, and let existing
 * editors/viewers open it. Idempotent; marked done in the settings document.
 */
async function migrateToBusinesses(db: Db): Promise<void> {
  const settings = db.collection<SettingsDoc>("settings");
  const app = await settings.findOne({ _id: "app" });
  if (app?.businessesMigratedAt) {
    // Documents written without a business by an older version still running
    // (e.g. during a rolling deploy) still belong to the first business.
    await assignOrphansToFirstBusiness(db);
    return;
  }

  const businesses = db.collection<BusinessDoc>("businesses");
  let first = await businesses.find({}).sort({ createdAt: 1, _id: 1 }).limit(1).next();
  if (!first) {
    // A fresh install has nothing to move: /setup creates the first business.
    if ((await db.collection("users").countDocuments({}, { limit: 1 })) === 0) return;
    await businesses.insertOne(businessFromLegacySettings(app, new Date())).catch((err) => {
      if (!isDuplicateKeyError(err)) throw err; // the other process (web / worker) made it first
    });
    first = await businesses.findOne({ _id: FIRST_BUSINESS_ID });
    if (!first) return;
  }

  const businessId = first._id;
  await assignOrphans(db, businessId);
  // Editors and viewers kept the access they had: the first business.
  await db
    .collection<UserDoc>("users")
    .updateMany({ role: { $in: ["editor", "viewer"] }, businessIds: { $exists: false } }, { $set: { businessIds: [businessId] } });
  await settings
    .updateOne({ _id: "app" }, { $set: { businessesMigratedAt: new Date() } }, { upsert: true })
    .catch((err) => {
      if (!isDuplicateKeyError(err)) throw err; // lost an upsert race: the other process wrote it
    });
  console.log(`[db] moved existing data into the business "${first.name}"`);
}

/** Give documents that have no business the given one. Idempotent, cheap with the businessId indexes. */
async function assignOrphans(db: Db, businessId: string): Promise<void> {
  for (const name of [...Object.values(BUSINESS_COLLECTIONS), "audit_log"]) {
    await db.collection(name).updateMany({ businessId: { $exists: false } }, { $set: { businessId } });
  }
  await db
    .collection("uploads.files")
    .updateMany({ "metadata.businessId": { $exists: false } }, { $set: { "metadata.businessId": businessId } });
}

async function assignOrphansToFirstBusiness(db: Db): Promise<void> {
  const first = await db.collection<BusinessDoc>("businesses").find({}).sort({ createdAt: 1, _id: 1 }).limit(1).next();
  if (first) await assignOrphans(db, first._id);
}

/** Pure: does this update try to change a document's business? (Never allowed through a scoped collection.) */
export function updateTouchesBusiness(update: unknown): boolean {
  if (Array.isArray(update)) return update.some((stage) => updateTouchesBusiness(stage));
  if (!update || typeof update !== "object") return false;
  return Object.entries(update as Record<string, unknown>).some(([op, fields]) => {
    if (op === "businessId") return true; // replacement-style document
    if (!op.startsWith("$") || !fields || typeof fields !== "object") return false;
    return Object.entries(fields as Record<string, unknown>).some(
      ([key, value]) => key === "businessId" || key.startsWith("businessId.") || (op === "$rename" && value === "businessId"),
    );
  });
}

/** After the first business is made on /setup: data already in the database (no users yet) joins it. */
export async function adoptUnassignedData(): Promise<void> {
  await assignOrphansToFirstBusiness(await getDb());
}
