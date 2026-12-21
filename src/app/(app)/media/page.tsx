import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui/layout";
import { getCurrentBusiness } from "@/lib/auth";
import { countLibraryImagesByFolder, imagePath, imageUrl, listLibraryImages } from "@/lib/files/uploads";
import { listFolders } from "@/lib/media";
import { getSettings } from "@/lib/settings";
import { MediaBrowser } from "./media-browser";
import type { MediaFolderItem, MediaImageItem } from "./types";

export const metadata: Metadata = { title: "Media" };

export default async function MediaPage({
  searchParams,
}: {
  searchParams: Promise<{ folder?: string | string[]; q?: string | string[] }>;
}) {
  const params = await searchParams;
  const folderParam = typeof params.folder === "string" && params.folder ? params.folder : null;
  const search = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";

  const [folders, current, settings] = await Promise.all([listFolders(), getCurrentBusiness(), getSettings()]);
  // A deleted (or another business's) folder: back to the top level.
  if (folderParam && !folders.some((f) => f.id === folderParam)) redirect("/media");

  // Business logos uploaded before logos were marked stay out of the library.
  const excludeIds = current?.business.logoFileId ? [current.business.logoFileId] : [];
  const [images, counts] = await Promise.all([
    listLibraryImages({ folderId: folderParam, search: search || undefined, excludeIds }),
    countLibraryImagesByFolder(excludeIds),
  ]);

  const folderItems: MediaFolderItem[] = folders.map((f) => ({
    id: f.id,
    name: f.name,
    parentId: f.parentId,
    imageCount: counts.get(f.id) ?? 0,
  }));
  const imageItems: MediaImageItem[] = images.map((image) => ({
    id: image.id,
    name: image.name,
    size: image.size,
    uploadedAt: image.uploadedAt.toISOString(),
    folderId: image.folderId,
    url: imageUrl(settings.appUrl, image.id),
    path: imagePath(image.id),
  }));

  return (
    <>
      <PageHeader title="Media" description="Upload images, sort them into folders and copy their links." />
      <MediaBrowser
        // Remount on navigation so selections and open menus don't carry over.
        key={`${folderParam ?? ""}|${search}`}
        folders={folderItems}
        images={imageItems}
        currentFolderId={folderParam}
        search={search}
      />
    </>
  );
}
