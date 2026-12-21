// Integration test: the Media library (folders + images) against a throwaway
// MongoDB (mongodb-memory-server, random port, temporary data folder).
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { MongoMemoryServer } from "mongodb-memory-server";

type DbModule = typeof import("@/db");
type ContextModule = typeof import("@/lib/business-context");
type UploadsModule = typeof import("@/lib/files/uploads");
type MediaModule = typeof import("@/lib/media");

let server: MongoMemoryServer;
let db: DbModule;
let ctx: ContextModule;
let uploads: UploadsModule;
let media: MediaModule;

const A = "media-business-a";
const B = "media-business-b";

/** Enough of a PNG for the type check (it reads the first bytes). */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const inA = <T>(fn: () => Promise<T>) => ctx.runWithBusiness(A, fn);
const inB = <T>(fn: () => Promise<T>) => ctx.runWithBusiness(B, fn);

async function upload(name: string, folderId: string | null, kind?: "logo"): Promise<string> {
  const result = await uploads.saveImage(PNG, name, "hamza@zextons.co.uk", { folderId, kind });
  assert.ok(result.ok);
  return result.image.id;
}

function created(result: Awaited<ReturnType<MediaModule["createFolder"]>>): string {
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result.id;
}

before(
  async () => {
    const { MongoMemoryServer } = await import("mongodb-memory-server");
    server = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    process.env.MONGODB_URI = server.getUri("media_test");
    db = await import("@/db");
    ctx = await import("@/lib/business-context");
    uploads = await import("@/lib/files/uploads");
    media = await import("@/lib/media");
  },
  { timeout: 10 * 60_000 }, // the MongoDB binary may still be downloading
);

after(async () => {
  if (db) await db.closeDb();
  if (server) await server.stop();
});

describe("media folders", () => {
  test("create, unique names per parent (any case), rename", async () => {
    await inA(async () => {
      const brand = created(await media.createFolder("Brand", null));
      created(await media.createFolder("Logos", brand));
      // Same name in another folder is fine; same name in the same folder isn't.
      created(await media.createFolder("Logos", null));
      const dup = await media.createFolder("  logos ", brand);
      assert.equal(dup.ok, false);

      assert.equal((await media.renameFolder(brand, "Zextons brand")).ok, true);
      assert.equal((await media.renameFolder(brand, "LOGOS")).ok, false, "a sibling is already called Logos");
      assert.equal((await media.createFolder("x", "no-such-folder")).ok, false);
    });
    // Another business has its own names and can't see these folders.
    await inB(async () => {
      created(await media.createFolder("Brand", null));
      assert.deepEqual((await media.listFolders()).map((f) => f.name), ["Brand"]);
    });
  });

  test("move: not into itself or below itself", async () => {
    await inA(async () => {
      const top = created(await media.createFolder("Campaigns", null));
      const child = created(await media.createFolder("2026", top));
      assert.equal((await media.moveFolder(top, child)).ok, false);
      assert.equal((await media.moveFolder(top, top)).ok, false);
      const other = created(await media.createFolder("Archive", null));
      assert.equal((await media.moveFolder(top, other)).ok, true);
      const moved = (await media.listFolders()).find((f) => f.id === top);
      assert.equal(moved?.parentId, other);
    });
  });
});

describe("media images", () => {
  test("upload into folders, list, count, rename, move", async () => {
    await inA(async () => {
      const folder = created(await media.createFolder("Products", null));
      const top = await upload("banner.png", null);
      const inside = await upload("phone.png", folder);
      await upload("logo.png", null, "logo");

      const topList = await uploads.listLibraryImages({ folderId: null });
      assert.deepEqual(topList.map((i) => i.id), [top], "logos stay out of the library");
      assert.deepEqual((await uploads.listLibraryImages({ folderId: folder })).map((i) => i.id), [inside]);
      assert.deepEqual((await uploads.listLibraryImages({ folderId: null, search: "PHO" })).map((i) => i.id), [inside]);
      assert.deepEqual(await uploads.listLibraryImages({ folderId: null, excludeIds: [top] }), []);

      const counts = await uploads.countLibraryImagesByFolder();
      assert.equal(counts.get(""), 1);
      assert.equal(counts.get(folder), 1);

      // The real type decides the extension; the link (id) doesn't change.
      assert.equal(await uploads.renameLibraryImage(top, "Summer sale.jpg"), "Summer sale.png");
      assert.equal(await uploads.moveLibraryImages([top], folder), 1);
      assert.equal((await uploads.listLibraryImages({ folderId: folder })).length, 2);
      assert.ok(await uploads.findImage(top), "still served by its public link");
    });
    // Another business can't touch them.
    const [id] = (await inA(() => uploads.listLibraryImages({ folderId: null, search: "Summer" }))).map((i) => i.id);
    await inB(async () => {
      assert.equal(await uploads.renameLibraryImage(id, "mine"), null);
      assert.equal(await uploads.moveLibraryImages([id], null), 0);
      assert.equal(await uploads.deleteLibraryImages([id]), 0);
      assert.deepEqual(await uploads.listLibraryImages({ folderId: null, search: "Summer" }), []);
    });
    assert.ok(await inA(() => uploads.findImage(id)));
  });

  test("deleting a folder deletes its folders, images and their bytes", async () => {
    const raw = (await db.getDb()).collection("uploads.chunks");
    await inA(async () => {
      const parent = created(await media.createFolder("Old offers", null));
      const child = created(await media.createFolder("2025", parent));
      const keep = created(await media.createFolder("Keep", null));
      const a = await upload("a.png", parent);
      const b = await upload("b.png", child);
      const kept = await upload("c.png", keep);

      const result = await media.deleteFolder(parent);
      assert.deepEqual(result, { ok: true, folders: 2, images: 2 });
      assert.equal(await uploads.findImage(a), null);
      assert.equal(await uploads.findImage(b), null);
      assert.equal(await raw.countDocuments({ files_id: { $in: [a, b] } as never }), 0);
      assert.ok(await uploads.findImage(kept));
      assert.deepEqual(
        (await media.listFolders()).filter((f) => [parent, child].includes(f.id)),
        [],
      );
      assert.equal((await media.deleteFolder(parent)).ok, false);
    });
  });
});
