import { collections, isDuplicateKeyError } from "@/db";
import { newId } from "@/db/schema";
import { deleteLibraryImages, libraryImageIdsInFolders } from "@/lib/files/uploads";
import { canMoveFolder, cleanFolderName, folderNameKey, subtreeIds, type FolderNode } from "./tree";

// Folders of the Media library (collection media_folders, per business).
// Images live in GridFS (src/lib/files/uploads.ts) and point at a folder with
// metadata.folderId. Names are unique among siblings, case-insensitive.

export interface MediaFolder extends FolderNode {
  createdAt: Date;
}

export type FolderResult = { ok: true; id: string } | { ok: false; error: string };

const NAME_TAKEN = "There's already a folder with that name here.";
const GONE = "That folder no longer exists.";

/** Every folder of the current business (folder trees are small). */
export async function listFolders(): Promise<MediaFolder[]> {
  const { mediaFolders } = await collections();
  const docs = await mediaFolders.find({}).sort({ name: 1 }).toArray();
  return docs.map((d) => ({ id: d._id, name: d.name, parentId: d.parentId ?? null, createdAt: d.createdAt }));
}

/** True when `id` is null (top level) or a folder of the current business. */
export async function folderExists(id: string | null): Promise<boolean> {
  if (id === null) return true;
  const { mediaFolders } = await collections();
  return (await mediaFolders.countDocuments({ _id: id }, { limit: 1 })) > 0;
}

export async function createFolder(rawName: unknown, parentId: string | null): Promise<FolderResult> {
  const check = cleanFolderName(rawName);
  if (!check.ok) return check;
  if (!(await folderExists(parentId))) return { ok: false, error: "The folder you're in no longer exists." };
  const { mediaFolders } = await collections();
  const now = new Date();
  const id = newId();
  try {
    await mediaFolders.insertOne({ _id: id, name: check.name, nameKey: folderNameKey(check.name), parentId, createdAt: now, updatedAt: now });
  } catch (err) {
    if (isDuplicateKeyError(err)) return { ok: false, error: NAME_TAKEN };
    throw err;
  }
  return { ok: true, id };
}

export async function renameFolder(id: string, rawName: unknown): Promise<FolderResult> {
  const check = cleanFolderName(rawName);
  if (!check.ok) return check;
  const { mediaFolders } = await collections();
  try {
    const result = await mediaFolders.updateOne(
      { _id: id },
      { $set: { name: check.name, nameKey: folderNameKey(check.name), updatedAt: new Date() } },
    );
    if (result.matchedCount === 0) return { ok: false, error: GONE };
  } catch (err) {
    if (isDuplicateKeyError(err)) return { ok: false, error: NAME_TAKEN };
    throw err;
  }
  return { ok: true, id };
}

/** Move a folder (with everything in it) into `targetId` (null = top level). */
export async function moveFolder(id: string, targetId: string | null): Promise<FolderResult> {
  const folders = await listFolders();
  if (!folders.some((f) => f.id === id)) return { ok: false, error: GONE };
  if (targetId !== null && !folders.some((f) => f.id === targetId)) return { ok: false, error: "The folder you picked no longer exists." };
  if (!canMoveFolder(folders, id, targetId)) return { ok: false, error: "A folder can't go inside itself or one of its own folders." };
  const { mediaFolders } = await collections();
  try {
    await mediaFolders.updateOne({ _id: id }, { $set: { parentId: targetId, updatedAt: new Date() } });
  } catch (err) {
    if (isDuplicateKeyError(err)) return { ok: false, error: "The folder you picked already has a folder with this name." };
    throw err;
  }
  return { ok: true, id };
}

/** Delete a folder, the folders inside it and all their images. */
export async function deleteFolder(id: string): Promise<{ ok: true; folders: number; images: number } | { ok: false; error: string }> {
  const folders = await listFolders();
  if (!folders.some((f) => f.id === id)) return { ok: false, error: GONE };
  const ids = subtreeIds(folders, id);
  const images = await deleteLibraryImages(await libraryImageIdsInFolders(ids));
  const { mediaFolders } = await collections();
  const result = await mediaFolders.deleteMany({ _id: { $in: ids } });
  // Anything uploaded into these folders while they were being deleted.
  const late = await deleteLibraryImages(await libraryImageIdsInFolders(ids));
  return { ok: true, folders: result.deletedCount, images: images + late };
}
