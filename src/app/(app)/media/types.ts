// Shapes passed from the Media page (server) to its browser (client).

export type MediaActionResult = { ok: true } | { ok: false; error: string };

export interface MediaFolderItem {
  id: string;
  name: string;
  parentId: string | null;
  /** Images directly in this folder. */
  imageCount: number;
}

export interface MediaImageItem {
  id: string;
  name: string;
  size: number;
  /** ISO date. */
  uploadedAt: string;
  folderId: string | null;
  /** Public link for emails and websites (uses the app URL from Settings). */
  url: string;
  /** Same file on this site, for thumbnails. */
  path: string;
}
