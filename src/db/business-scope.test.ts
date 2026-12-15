// Integration test: business scoping, the pre-business migration and
// per-business settings, against a throwaway MongoDB (mongodb-memory-server,
// random port, temporary data folder). Each scenario uses its own database,
// picked by changing the path of MONGODB_URI (getDb() reconnects when it changes).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { MongoClient, type Collection, type Document } from "mongodb";
import type { MongoMemoryServer } from "mongodb-memory-server";

type DbModule = typeof import("@/db");
type ContextModule = typeof import("@/lib/business-context");
type SettingsModule = typeof import("@/lib/settings");

let server: MongoMemoryServer;
let db: DbModule;
let ctx: ContextModule;
let settingsLib: SettingsModule;

const A = "business-a";
const B = "business-b";

function uriFor(dbName: string): string {
  return server.getUri(dbName);
}

/** Point the app at another database (the next getDb() reconnects and runs ensureIndexes + migration). */
async function useDatabase(dbName: string): Promise<void> {
  await db.closeDb();
  process.env.MONGODB_URI = uriFor(dbName);
  settingsLib.invalidateSettingsCache();
}

/** Scoped collection without the doc types, so tests can insert partial documents. */
type AnyDoc = Document & { _id: string };

function loose<T extends Document>(c: Collection<T>): Collection<AnyDoc> {
  return c as unknown as Collection<AnyDoc>;
}

const now = new Date("2026-01-01T00:00:00Z");

function contact(id: string, email: string, extra: Document = {}): AnyDoc {
  return {
    _id: id,
    email,
    firstName: null,
    lastName: null,
    fields: {},
    status: "subscribed",
    source: "manual",
    listIds: [],
    unsubscribedAt: null,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

function business(id: string, name: string, fromEmail: string, smtpHost: string): AnyDoc {
  return {
    _id: id,
    name,
    website: null,
    logoFileId: null,
    fromName: name,
    fromEmail,
    replyTo: "",
    companyAddress: "",
    unsubscribeFooter: true,
    timeZone: "Europe/London",
    sendRatePerSecond: 5,
    dailySendLimit: 0,
    bouncePauseRate: 8,
    smtp: { host: smtpHost, port: 587, secure: false, user: "", pass: "" },
    createdAt: now,
    updatedAt: now,
  };
}

before(
  async () => {
    const { MongoMemoryServer } = await import("mongodb-memory-server");
    // Random free port and a temporary dbPath (removed on stop). Never 27017.
    server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    process.env.MONGODB_URI = uriFor("scope_test");
    db = await import("@/db");
    ctx = await import("@/lib/business-context");
    settingsLib = await import("@/lib/settings");
  },
  { timeout: 10 * 60_000 }, // the MongoDB binary may still be downloading
);

after(async () => {
  if (db) await db.closeDb();
  if (server) await server.stop();
});

describe("business-scoped collections", () => {
  before(async () => {
    await useDatabase("scope_test");
  });

  test("inserts get the business id (collectionsFor and runWithBusiness)", async () => {
    const contactsA = loose((await db.collectionsFor(A)).contacts);
    await contactsA.insertOne(contact("a1", "one@zextons.co.uk"));
    // A businessId passed by the caller never wins over the scope.
    await contactsA.insertMany([
      contact("a2", "two@zextons.co.uk", { businessId: B }),
      contact("a3", "three@zextons.co.uk", { tags: ["vip"] }),
    ]);

    await ctx.runWithBusiness(B, async () => {
      const { contacts } = await db.collections();
      await loose(contacts).insertOne(contact("b1", "one@zextons.co.uk"));
    });

    const raw = (await db.globalCollections()).contacts;
    const byId = Object.fromEntries((await raw.find({}).toArray()).map((d) => [d._id, d.businessId]));
    assert.deepEqual(byId, { a1: A, a2: A, a3: A, b1: B });
  });

  test("reads through business B never see A's documents", async () => {
    const contactsB = loose((await db.collectionsFor(B)).contacts);

    assert.deepEqual((await contactsB.find({}).toArray()).map((d) => d._id), ["b1"]);
    assert.deepEqual((await contactsB.find().toArray()).map((d) => d._id), ["b1"]);
    assert.equal(await contactsB.findOne({ _id: "a1" }), null);
    // Asking for A's business id explicitly still gets B's scope.
    assert.equal(await contactsB.findOne({ _id: "a1", businessId: A }), null);
    assert.equal(await contactsB.countDocuments(), 1);
    // The scope's businessId replaces the caller's: this counts B's own contact.
    assert.equal(await contactsB.countDocuments({ businessId: A }), 1);
    assert.deepEqual(await contactsB.distinct("_id"), ["b1"]);
    assert.deepEqual(await contactsB.distinct("_id", { email: "two@zextons.co.uk" }), []);

    const grouped = await contactsB.aggregate([{ $group: { _id: "$businessId", n: { $sum: 1 } } }]).toArray();
    assert.deepEqual(grouped, [{ _id: B, n: 1 }]);
    // Even a pipeline that tries to match A first is limited to B.
    assert.deepEqual(await contactsB.aggregate([{ $match: { businessId: A } }]).toArray(), []);

    await ctx.runWithBusiness(A, async () => {
      const { contacts } = await db.collections();
      assert.equal(await contacts.countDocuments({}), 3);
    });
  });

  test("writes through business B never touch A's documents", async () => {
    const contactsB = loose((await db.collectionsFor(B)).contacts);
    const raw = loose((await db.globalCollections()).contacts);
    const snapshotA = async () => raw.find({ businessId: A }).sort({ _id: 1 }).toArray();
    const before = await snapshotA();

    const many = await contactsB.updateMany({}, { $set: { firstName: "Zextons" } });
    assert.equal(many.matchedCount, 1);
    const one = await contactsB.updateOne({ _id: "a1" }, { $set: { firstName: "Leak" } });
    assert.equal(one.matchedCount, 0);

    const found = await contactsB.findOneAndUpdate({ _id: "a2" }, { $set: { firstName: "Leak" } }, { returnDocument: "after" });
    assert.equal(found, null);

    const bulk = await contactsB.bulkWrite(
      [
        { updateOne: { filter: { _id: "a1" }, update: { $set: { firstName: "Leak" } } } },
        { updateMany: { filter: {}, update: { $set: { lastName: "Bulk" } } } },
        { deleteOne: { filter: { _id: "a3" } } },
        { replaceOne: { filter: { _id: "a2" }, replacement: contact("a2", "leak@zextons.co.uk") } },
        { insertOne: { document: contact("b2", "bulk@zextons.co.uk", { businessId: A }) } },
      ],
      { ordered: true },
    );
    assert.equal(bulk.matchedCount, 1); // only b1 (updateMany); updateOne + replaceOne on A's ids match nothing
    assert.equal(bulk.deletedCount, 0);
    assert.equal(bulk.insertedCount, 1);
    assert.equal((await raw.findOne({ _id: "b2" }))?.businessId, B);

    const deleted = await contactsB.deleteMany({ _id: { $in: ["a1", "a2", "a3", "b2"] } });
    assert.equal(deleted.deletedCount, 1); // b2 only
    assert.equal(await contactsB.deleteOne({ _id: "a1" }).then((r) => r.deletedCount), 0);
    assert.equal(await contactsB.findOneAndDelete({ _id: "a1" }), null);

    assert.deepEqual(await snapshotA(), before);
    assert.equal((await raw.findOne({ _id: "b1" }))?.firstName, "Zextons");
    assert.equal((await raw.findOne({ _id: "b1" }))?.lastName, "Bulk");
  });

  test("upserts get the business id", async () => {
    const listsB = loose((await db.collectionsFor(B)).lists);
    const raw = loose((await db.globalCollections()).lists);

    await listsB.updateOne({ _id: "l-upsert-1" }, { $set: { name: "Customers", description: null } }, { upsert: true });
    await listsB.findOneAndUpdate({ _id: "l-upsert-2" }, { $set: { name: "Leads" } }, { upsert: true });
    await listsB.bulkWrite([{ updateOne: { filter: { _id: "l-upsert-3" }, update: { $set: { name: "VIP" } }, upsert: true } }]);

    const docs = await raw.find({ _id: { $in: ["l-upsert-1", "l-upsert-2", "l-upsert-3"] } }).toArray();
    assert.equal(docs.length, 3);
    for (const d of docs) assert.equal(d.businessId, B, `${d._id} businessId`);

    // An upsert in A with B's _id can't take over B's document.
    const listsA = loose((await db.collectionsFor(A)).lists);
    await assert.rejects(
      listsA.updateOne({ _id: "l-upsert-1" }, { $set: { name: "Taken" } }, { upsert: true }),
      (err) => db.isDuplicateKeyError(err),
    );
    assert.equal((await raw.findOne({ _id: "l-upsert-1" }))?.name, "Customers");
  });

  test("the same email can be a contact in two businesses, but only once per business", async () => {
    const contactsA = loose((await db.collectionsFor(A)).contacts);
    const contactsB = loose((await db.collectionsFor(B)).contacts);
    await contactsA.insertOne(contact("dup-a", "shared@zextons.co.uk"));
    await contactsB.insertOne(contact("dup-b", "shared@zextons.co.uk"));
    await assert.rejects(contactsA.insertOne(contact("dup-a2", "shared@zextons.co.uk")), (err) => db.isDuplicateKeyError(err));
    await assert.rejects(contactsB.insertOne(contact("dup-b2", "shared@zextons.co.uk")), (err) => db.isDuplicateKeyError(err));

    const indexes = await (await db.globalCollections()).contacts.indexes();
    const scoped = indexes.find((i) => JSON.stringify(i.key) === JSON.stringify({ businessId: 1, email: 1 }));
    assert.equal(scoped?.unique, true);
    assert.equal(indexes.some((i) => i.name === "email_1"), false);
  });

  test("methods the proxy doesn't handle throw", async () => {
    const contactsA = loose((await db.collectionsFor(A)).contacts);
    assert.throws(() => contactsA.estimatedDocumentCount(), /not available on a business-scoped collection/);
    assert.throws(() => contactsA.replaceOne({ _id: "a1" }, {}), /not available/);
    assert.throws(() => contactsA.findOneAndReplace({ _id: "a1" }, {}), /not available/);
    assert.throws(() => contactsA.watch(), /not available/);
    assert.throws(() => contactsA.drop(), /not available/);
    // Pass-through members still work.
    assert.equal(contactsA.collectionName, "contacts");
    assert.ok(Array.isArray(await contactsA.indexes()));
  });

  test("bulkWrite rejects operations it can't scope", async () => {
    const contactsA = loose((await db.collectionsFor(A)).contacts);
    assert.throws(
      () => contactsA.bulkWrite([{ unknownOp: {} } as never]),
      /Unsupported bulk operation/,
    );
  });

  test("collections() without a business rejects with NoBusinessError", async () => {
    await assert.rejects(db.collections(), ctx.NoBusinessError);

    await ctx.runWithBusinessToBeSet(async () => {
      await assert.rejects(db.collections(), ctx.NoBusinessError);
      ctx.fillBusiness(B);
      const { contacts } = await db.collections();
      assert.deepEqual((await contacts.distinct("businessId")).sort(), [B]);
    });

    assert.throws(() => ctx.runWithBusiness("", () => 1), ctx.NoBusinessError);
    await assert.rejects(db.collectionsFor(""), /business id is required/);
  });
});

describe("migration of an install from before businesses", () => {
  const DB_NAME = "legacy_test";

  before(async () => {
    await db.closeDb();
    // Seed the raw database the way an old install left it.
    const client = new MongoClient(uriFor(DB_NAME));
    try {
      await client.connect();
      const raw = client.db(DB_NAME);
      await raw.collection("users").insertMany([
        { _id: "u-admin", email: "admin@zextons.co.uk", passwordHash: "x", createdAt: now, updatedAt: now } as Document,
        { _id: "u-editor", email: "editor@zextons.co.uk", passwordHash: "x", role: "editor", createdAt: now, updatedAt: now } as Document,
        { _id: "u-viewer", email: "viewer@zextons.co.uk", passwordHash: "x", role: "viewer", businessIds: ["other"], createdAt: now, updatedAt: now } as Document,
      ]);
      await raw.collection("settings").insertOne({
        _id: "app",
        appUrl: "https://marketing.zextons.co.uk",
        fromName: "Zextons",
        fromEmail: "news@zextons.co.uk",
        replyTo: "hello@zextons.co.uk",
        companyAddress: "1 High Street, London",
        sendRatePerSecond: 3,
        dailySendLimit: 500,
        smtp: { host: "smtp.zextons.co.uk", port: 465, secure: true, user: "mailer", pass: "secret" },
        updatedAt: now,
      } as Document);
      await raw.collection("contacts").createIndex({ email: 1 }, { unique: true, name: "email_1" });
      await raw.collection<AnyDoc>("contacts").insertMany([contact("c1", "one@zextons.co.uk"), contact("c2", "two@zextons.co.uk")]);
      await raw.collection("lists").insertOne({ _id: "l1", name: "Customers", description: null, createdAt: now, updatedAt: now } as Document);
      await raw.collection("campaigns").insertOne({ _id: "k1", name: "Launch", subject: "Hi", listIds: ["l1"], status: "sent", createdAt: now, updatedAt: now } as Document);
      await raw.collection("sends").insertOne({ _id: "s1", campaignId: "k1", contactId: "c1", email: "one@zextons.co.uk", status: "sent", createdAt: now } as Document);
      await raw.collection("audit_log").insertOne({ _id: "log1", action: "campaign.send", createdAt: now } as Document);
      await raw.collection("uploads.files").insertOne({ _id: "f1", filename: "logo.png", length: 1, chunkSize: 255, uploadDate: now, metadata: {} } as Document);
    } finally {
      await client.close();
    }
    process.env.MONGODB_URI = uriFor(DB_NAME);
    settingsLib.invalidateSettingsCache();
  });

  async function snapshot() {
    const raw = await db.getDb();
    const out: Record<string, Document[]> = {};
    for (const name of ["businesses", "settings", "users", "contacts", "lists", "campaigns", "sends", "audit_log", "uploads.files"]) {
      out[name] = await raw.collection(name).find({}).sort({ _id: 1 }).toArray();
    }
    return out;
  }

  test("connecting moves everything into the first business", async () => {
    const raw = await db.getDb(); // connect: ensureIndexes + migrateToBusinesses

    const businesses = await raw.collection("businesses").find({}).toArray();
    assert.equal(businesses.length, 1);
    const first = businesses[0];
    assert.equal(first._id, db.FIRST_BUSINESS_ID);
    assert.equal(first.name, "Zextons");
    assert.equal(first.fromName, "Zextons");
    assert.equal(first.fromEmail, "news@zextons.co.uk");
    assert.equal(first.replyTo, "hello@zextons.co.uk");
    assert.equal(first.companyAddress, "1 High Street, London");
    assert.equal(first.sendRatePerSecond, 3);
    assert.equal(first.dailySendLimit, 500);
    assert.equal(first.bouncePauseRate, 8); // default: not in the old settings
    assert.deepEqual(first.smtp, { host: "smtp.zextons.co.uk", port: 465, secure: true, user: "mailer", pass: "secret" });

    for (const name of ["contacts", "lists", "campaigns", "sends", "audit_log"]) {
      const missing = await raw.collection(name).countDocuments({ businessId: { $ne: db.FIRST_BUSINESS_ID } });
      assert.equal(missing, 0, `${name} without the first business`);
    }
    assert.equal((await raw.collection("uploads.files").findOne({ _id: "f1" as never }))?.metadata?.businessId, db.FIRST_BUSINESS_ID);

    const users = Object.fromEntries((await raw.collection("users").find({}).toArray()).map((u) => [u._id, u.businessIds]));
    assert.equal(users["u-admin"], undefined); // admins open every business
    assert.deepEqual(users["u-editor"], [db.FIRST_BUSINESS_ID]);
    assert.deepEqual(users["u-viewer"], ["other"]); // already had a choice: kept

    const app = await raw.collection("settings").findOne({ _id: "app" as never });
    assert.ok(app?.businessesMigratedAt instanceof Date);

    const indexes = await raw.collection("contacts").indexes();
    assert.equal(indexes.some((i) => i.name === "email_1"), false);
    assert.ok(indexes.some((i) => JSON.stringify(i.key) === JSON.stringify({ businessId: 1, email: 1 }) && i.unique));

    // The migrated data is visible through the first business, and settings come from it.
    const { contacts } = await db.collectionsFor(db.FIRST_BUSINESS_ID);
    assert.equal(await contacts.countDocuments({}), 2);
    const s = await settingsLib.getSettingsFor(db.FIRST_BUSINESS_ID);
    assert.equal(s.fromEmail, "news@zextons.co.uk");
    assert.equal(s.appUrl, "https://marketing.zextons.co.uk");
    assert.equal(s.businessName, "Zextons");
  });

  test("connecting again changes nothing", async () => {
    const first = await snapshot();
    await db.closeDb();
    await db.getDb(); // fresh connection: migration runs again
    const second = await snapshot();
    assert.deepEqual(second, first);
  });

  test("a document written later without a business joins the first business on the next connect", async () => {
    // E.g. an older version still running during a deploy: its writes must not become invisible.
    const raw = await db.getDb();
    await raw.collection<AnyDoc>("contacts").insertOne(contact("late", "late@zextons.co.uk"));
    await db.closeDb();
    const again = await db.getDb();
    assert.equal((await again.collection("contacts").findOne({ _id: "late" as never }))?.businessId, db.FIRST_BUSINESS_ID);
  });

  test("an update can't move a document to another business", async () => {
    const { contacts } = await db.collectionsFor(db.FIRST_BUSINESS_ID);
    assert.throws(() => contacts.updateMany({}, { $set: { businessId: "other" } }), /may not change businessId/);
    assert.throws(() => contacts.updateOne({}, { $unset: { businessId: "" } }), /may not change businessId/);
    assert.throws(() => contacts.bulkWrite([{ updateOne: { filter: {}, update: { $set: { businessId: "x" } } } }]), /may not change businessId/);
  });

  test("a fresh install (no users) is left alone", async () => {
    await useDatabase("fresh_test");
    const raw = await db.getDb();
    assert.equal(await raw.collection("businesses").countDocuments(), 0);
    assert.equal(await raw.collection("settings").countDocuments(), 0);
  });
});

describe("settings per business", () => {
  before(async () => {
    await useDatabase("settings_test");
    const { businesses } = await db.globalCollections();
    await loose(businesses).insertMany([
      business(A, "Zextons Retail", "retail@zextons.co.uk", "smtp-a.zextons.co.uk"),
      business(B, "Zextons Trade", "trade@zextons.co.uk", "smtp-b.zextons.co.uk"),
    ]);
    settingsLib.invalidateSettingsCache();
  });

  test("getSettingsFor returns each business's own sender and email server", async () => {
    const a = await settingsLib.getSettingsFor(A);
    const b = await settingsLib.getSettingsFor(B);
    assert.equal(a.businessId, A);
    assert.equal(a.fromEmail, "retail@zextons.co.uk");
    assert.equal(a.smtp.host, "smtp-a.zextons.co.uk");
    assert.equal(b.businessId, B);
    assert.equal(b.fromEmail, "trade@zextons.co.uk");
    assert.equal(b.smtp.host, "smtp-b.zextons.co.uk");
  });

  test("getSettings follows the current business", async () => {
    const b = await ctx.runWithBusiness(B, () => settingsLib.getSettings());
    assert.equal(b.fromEmail, "trade@zextons.co.uk");
  });

  test("updateSettings({ fromName }, a) changes only a", async () => {
    const updated = await settingsLib.updateSettings({ fromName: "Zextons Shop", smtp: { port: 2525 } }, A);
    assert.equal(updated.fromName, "Zextons Shop");
    assert.equal(updated.smtp.port, 2525);
    assert.equal(updated.smtp.host, "smtp-a.zextons.co.uk"); // other smtp fields kept

    settingsLib.invalidateSettingsCache();
    const a = await settingsLib.getSettingsFor(A);
    const b = await settingsLib.getSettingsFor(B);
    assert.equal(a.fromName, "Zextons Shop");
    assert.equal(b.fromName, "Zextons Trade");
    assert.equal(b.smtp.port, 587);
  });

  test("updateSettings without a business rejects for business fields", async () => {
    await assert.rejects(settingsLib.updateSettings({ fromName: "Nobody" }), ctx.NoBusinessError);
    settingsLib.invalidateSettingsCache();
    assert.equal((await settingsLib.getSettingsFor(B)).fromName, "Zextons Trade");
  });
});
