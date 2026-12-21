"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { requirePermission } from "@/lib/auth";
import { IMAGE_EMPTY_ERROR, IMAGE_SIZE_ERROR, MAX_IMAGE_BYTES } from "@/lib/files/image-type";
import { deleteLibraryImages, moveLibraryImages, renameLibraryImage, saveImage } from "@/lib/files/uploads";
import { createFolder, deleteFolder, folderExists, moveFolder, renameFolder } from "@/lib/media";
import type { MediaActionResult } from "./types";

// Media library: upload, rename, move and delete images and folders.
// Every action checks the role first and works in the current business only.

const MAX_IDS = 500;

function folderIdFrom(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function idsFrom(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, MAX_IDS) : [];
}

function done(result: MediaActionResult): MediaActionResult {
  if (result.ok) revalidatePath("/media");
  return result;
}

/** Upload one image (form field "file") into folder "folderId" (empty = top level). */
export async function uploadMediaAction(formData: FormData): Promise<MediaActionResult> {
  const session = await requirePermission("edit");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: IMAGE_EMPTY_ERROR };
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, error: `${file.name}: ${IMAGE_SIZE_ERROR}` };
  const folderId = folderIdFrom(formData.get("folderId"));
  if (!(await folderExists(folderId))) return { ok: false, error: "The folder you're in no longer exists." };
  try {
    const result = await saveImage(new Uint8Array(await file.arrayBuffer()), file.name, session.email, { folderId });
    if (!result.ok) return { ok: false, error: `${file.name}: ${result.error}` };
  } catch (err) {
    console.error("[media] upload failed", err);
    return { ok: false, error: `${file.name} couldn't be saved. Please try again.` };
  }
  return done({ ok: true });
}

export async function createFolderAction(name: string, parentId: string | null): Promise<MediaActionResult> {
  await requirePermission("edit");
  return done(await createFolder(name, folderIdFrom(parentId)));
}

export async function renameFolderAction(id: string, name: string): Promise<MediaActionResult> {
  await requirePermission("edit");
  return done(await renameFolder(String(id), name));
}

export async function moveFolderAction(id: string, targetId: string | null): Promise<MediaActionResult> {
  await requirePermission("edit");
  return done(await moveFolder(String(id), folderIdFrom(targetId)));
}

export async function deleteFolderAction(id: string): Promise<MediaActionResult> {
  const session = await requirePermission("delete");
  const result = await deleteFolder(String(id));
  if (!result.ok) return result;
  await audit(session, "media_folder.delete", {
    type: "media_folder",
    id: String(id),
    details: { folders: result.folders, images: result.images },
  });
  return done({ ok: true });
}

export async function renameImageAction(id: string, name: string): Promise<MediaActionResult> {
  await requirePermission("edit");
  const clean = String(name ?? "").trim();
  if (!clean) return { ok: false, error: "Enter a name." };
  const saved = await renameLibraryImage(String(id), clean);
  return done(saved ? { ok: true } : { ok: false, error: "That image no longer exists." });
}

export async function moveImagesAction(ids: string[], folderId: string | null): Promise<MediaActionResult> {
  await requirePermission("edit");
  const target = folderIdFrom(folderId);
  if (!(await folderExists(target))) return { ok: false, error: "The folder you picked no longer exists." };
  const moved = await moveLibraryImages(idsFrom(ids), target);
  return done(moved > 0 ? { ok: true } : { ok: false, error: "Those images no longer exist." });
}

export async function deleteImagesAction(ids: string[]): Promise<MediaActionResult> {
  const session = await requirePermission("delete");
  const list = idsFrom(ids);
  const deleted = await deleteLibraryImages(list);
  if (deleted > 0) {
    await audit(session, "media.delete", { type: "media", id: list.length === 1 ? list[0] : null, details: { images: deleted } });
  }
  // Already gone counts as done: the user wanted them deleted.
  return done({ ok: true });
}
