import type { Readable } from "node:stream";
import { GridFSBucket, type Collection, type ObjectId } from "mongodb";
import { getDb } from "@/db";
import { currentBusinessId } from "@/lib/business-context";
import { escapeRegex } from "@/lib/contacts/search";
import { newId } from "@/db/schema";
import { checkImage, cleanImageName, isImageContentType, type ImageContentType } from "./image-type";

// Images uploaded for use in emails, stored in MongoDB GridFS (bucket
// "uploads": collections uploads.files + uploads.chunks) so they travel with
// the database - no disk or object storage to configure. They are served
// publicly by GET /api/files/<id>, because recipients' mail clients fetch them.

export const UPLOADS_BUCKET = "uploads";

/** [uploads.files] Like every other collection, `_id` is a string UUID. */
interface UploadFileDoc {
  _id: string;
  length: number;
  chunkSize: number;
  uploadDate: Date;
  filename: string;
  metadata?: {
    /** Detected from the file's bytes at upload time. */
    contentType?: string;
    /** Email of the admin who uploaded it. */
    uploadedBy?: string | null;
    /** The business whose image library it is in. */
    businessId?: string | null;
    /** Media library folder (media_folders); null/missing = top level. */
    folderId?: string | null;
    /** "logo" = a business logo: kept out of the Media library so it can't be deleted from there. */
    kind?: "logo";
  };
}

export interface StoredImage {
  id: string;
  name: string;
  contentType: ImageContentType;
  /** Bytes. */
  size: number;
  uploadedAt: Date;
  /** Media library folder; null = top level. */
  folderId: string | null;
}

const FILE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** File ids are UUIDs; anything else can't exist - skip the query. */
export function isPlausibleFileId(id: string): boolean {
  return FILE_ID_RE.test(id);
}

/** Path of the public route that serves an upload. */
export function imagePath(id: string): string {
  return `/api/files/${id}`;
}

/** Absolute URL for use inside emails (`appUrl` from settings). */
export function imageUrl(appUrl: string, id: string): string {
  return appUrl.trim().replace(/\/+$/, "") + imagePath(id);
}

// The driver types GridFS ids as ObjectId, but stores and queries whatever it
// is given; we use string UUIDs like everywhere else in this app.
const gridId = (id: string) => id as unknown as ObjectId;

const globalForUploads = globalThis as unknown as { uploadsIndexed?: Promise<unknown> };

async function open(): Promise<{ bucket: GridFSBucket; files: Collection<UploadFileDoc> }> {
  const db = await getDb();
  const files = db.collection<UploadFileDoc>(`${UPLOADS_BUCKET}.files`);
  // For the "recent images" list and the Media library. Once per process; a failure only costs speed.
  globalForUploads.uploadsIndexed ??= Promise.all([
    files.createIndex({ uploadDate: -1 }),
    files.createIndex({ "metadata.businessId": 1, "metadata.folderId": 1, uploadDate: -1 }),
  ]).catch(() => {});
  return { bucket: new GridFSBucket(db, { bucketName: UPLOADS_BUCKET }), files };
}

function toStoredImage(doc: UploadFileDoc): StoredImage | null {
  const contentType = doc.metadata?.contentType;
  if (!isImageContentType(contentType)) return null;
  return {
    id: doc._id,
    name: doc.filename,
    contentType,
    size: doc.length,
    uploadedAt: doc.uploadDate,
    folderId: doc.metadata?.folderId ?? null,
  };
}

export type SaveImageResult = { ok: true; image: StoredImage } | { ok: false; error: string };

/**
 * Validate (size, real file type) and store an uploaded image.
 * `name` is only a label; the content type comes from the bytes.
 */
export async function saveImage(
  bytes: Uint8Array,
  name: string,
  uploadedBy: string | null,
  options: { folderId?: string | null; kind?: "logo" } = {},
): Promise<SaveImageResult> {
  const check = checkImage(bytes);
  if (!check.ok) return check;

  const { bucket } = await open();
  const id = newId();
  const filename = cleanImageName(name, check.contentType);
  const stream = bucket.openUploadStreamWithId(gridId(id), filename, {
    // Each business has its own image library (the public /api/files/<id> link works for all).
    metadata: {
      contentType: check.contentType,
      uploadedBy,
      businessId: await currentBusinessId(),
      folderId: options.folderId ?? null,
      ...(options.kind ? { kind: options.kind } : {}),
    },
  });
  await new Promise<void>((resolve, reject) => {
    stream.once("finish", () => resolve());
    stream.once("error", reject);
    stream.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });

  return {
    ok: true,
    image: {
      id,
      name: filename,
      contentType: check.contentType,
      size: bytes.length,
      uploadedAt: new Date(),
      folderId: options.folderId ?? null,
    },
  };
}

/** Metadata of one upload; null for unknown ids (and anything that isn't an image we stored). */
export async function findImage(id: string): Promise<StoredImage | null> {
  if (!isPlausibleFileId(id)) return null;
  const { files } = await open();
  const doc = await files.findOne({ _id: id });
  return doc ? toStoredImage(doc) : null;
}

/** The file's bytes as a Node stream. Call findImage() first to make sure it exists. */
export async function openImageStream(id: string): Promise<Readable> {
  const { bucket } = await open();
  return bucket.openDownloadStream(gridId(id));
}

/** Newest uploads of the current business first. */
export async function listRecentImages(limit = 24): Promise<StoredImage[]> {
  const { files } = await open();
  const docs = await files
    .find({ "metadata.businessId": await currentBusinessId() })
    .sort({ uploadDate: -1, _id: 1 })
    .limit(Math.min(100, Math.max(1, limit)))
    .toArray();
  return docs.map(toStoredImage).filter((image): image is StoredImage => image !== null);
}

/** Delete an upload of the current business and its chunks. False when it didn't exist. */
export async function deleteImage(id: string): Promise<boolean> {
  if (!isPlausibleFileId(id)) return false;
  const { bucket, files } = await open();
  const businessId = await currentBusinessId();
  if ((await files.countDocuments({ _id: id, "metadata.businessId": businessId }, { limit: 1 })) === 0) return false;
  try {
    await bucket.delete(gridId(id));
    return true;
  } catch {
    // Deleted by someone else in the meantime.
    return false;
  }
}

// ---------------------------------------------------------------------------
// Media library (src/app/(app)/media): images of the current business in folders.
// Folder documents live in media_folders (src/lib/media); here only the files.
// ---------------------------------------------------------------------------

/** Images of the current business in the library (never business logos). */
async function libraryFilter(extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return { "metadata.businessId": await currentBusinessId(), "metadata.kind": { $ne: "logo" }, ...extra };
}

/**
 * Images directly in `folderId` (null = top level), newest first; with `search`,
 * images whose name contains it, in every folder. Older uploads without a folder
 * are at the top level. `excludeIds` keeps business logos uploaded before
 * metadata.kind existed out of the list.
 */
export async function listLibraryImages(
  options: { folderId: string | null; search?: string; excludeIds?: string[]; limit?: number },
): Promise<StoredImage[]> {
  const { files } = await open();
  const search = options.search?.trim();
  const filter = await libraryFilter(
    search
      ? { filename: { $regex: escapeRegex(search), $options: "i" } }
      : { "metadata.folderId": options.folderId },
  );
  if (options.excludeIds?.length) filter._id = { $nin: options.excludeIds };
  const docs = await files
    .find(filter)
    .sort({ uploadDate: -1, _id: 1 })
    .limit(Math.min(2000, Math.max(1, options.limit ?? 1000)))
    .toArray();
  return docs.map(toStoredImage).filter((image): image is StoredImage => image !== null);
}

/** Number of images directly in each folder ("" = top level). */
export async function countLibraryImagesByFolder(excludeIds: string[] = []): Promise<Map<string, number>> {
  const { files } = await open();
  const match = await libraryFilter(excludeIds.length ? { _id: { $nin: excludeIds } } : {});
  const rows = await files
    .aggregate<{ _id: string | null; n: number }>([{ $match: match }, { $group: { _id: "$metadata.folderId", n: { $sum: 1 } } }])
    .toArray();
  return new Map(rows.map((r) => [r._id ?? "", r.n]));
}

/** Rename an image (its extension always matches its real type). Returns the new name, or null if not found. */
export async function renameLibraryImage(id: string, name: string): Promise<string | null> {
  if (!isPlausibleFileId(id)) return null;
  const { files } = await open();
  const doc = await files.findOne(await libraryFilter({ _id: id }));
  const contentType = doc?.metadata?.contentType;
  if (!doc || !isImageContentType(contentType)) return null;
  const filename = cleanImageName(name, contentType);
  await files.updateOne({ _id: id }, { $set: { filename } });
  return filename;
}

/** Move images of the current business into `folderId` (null = top level). Returns how many moved. */
export async function moveLibraryImages(ids: string[], folderId: string | null): Promise<number> {
  const valid = ids.filter(isPlausibleFileId);
  if (!valid.length) return 0;
  const { files } = await open();
  const result = await files.updateMany(await libraryFilter({ _id: { $in: valid } }), { $set: { "metadata.folderId": folderId } });
  return result.matchedCount;
}

/** Delete images of the current business (and their chunks). Returns how many were deleted. */
export async function deleteLibraryImages(ids: string[]): Promise<number> {
  const valid = ids.filter(isPlausibleFileId);
  if (!valid.length) return 0;
  const { bucket, files } = await open();
  const found = await files.find(await libraryFilter({ _id: { $in: valid } }), { projection: { _id: 1 } }).toArray();
  let deleted = 0;
  for (const { _id } of found) {
    try {
      await bucket.delete(gridId(_id));
      deleted++;
    } catch {
      // Deleted by someone else in the meantime.
    }
  }
  return deleted;
}

/** Ids of the current business's images in any of these folders. */
export async function libraryImageIdsInFolders(folderIds: string[]): Promise<string[]> {
  if (!folderIds.length) return [];
  const { files } = await open();
  const docs = await files
    .find(await libraryFilter({ "metadata.folderId": { $in: folderIds } }), { projection: { _id: 1 } })
    .toArray();
  return docs.map((d) => d._id);
}
