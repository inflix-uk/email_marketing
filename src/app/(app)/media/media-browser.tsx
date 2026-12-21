"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/email-editor/controls";
import { useCan } from "@/components/role-context";
import { Button } from "@/components/ui/button";
import { Alert, Input, Select } from "@/components/ui/form";
import { EmptyState } from "@/components/ui/layout";
import { IMAGE_ACCEPT, IMAGE_SIZE_ERROR, IMAGE_TYPE_ERROR, isImageContentType, MAX_IMAGE_BYTES } from "@/lib/files/image-type";
import { canMoveFolder, childrenOf, flattenTree, pathTo, subtreeIds } from "@/lib/media/tree";
import { cn, formatDate } from "@/lib/utils";
import {
  createFolderAction,
  deleteFolderAction,
  deleteImagesAction,
  moveFolderAction,
  moveImagesAction,
  renameFolderAction,
  renameImageAction,
  uploadMediaAction,
} from "./actions";
import type { MediaActionResult, MediaFolderItem, MediaImageItem } from "./types";

// The Media library: folders (any depth) and images. Folders open by URL
// (?folder=<id>), so the back button and shared links work. Every change is a
// server action; the page re-renders with fresh data afterwards.

const ROOT_LABEL = "Media";

type DialogState =
  | { kind: "new-folder" }
  | { kind: "rename-folder"; folder: MediaFolderItem }
  | { kind: "rename-image"; image: MediaImageItem }
  | { kind: "move"; folderId?: string; imageIds?: string[] }
  | { kind: "delete-folder"; folder: MediaFolderItem }
  | { kind: "delete-images"; imageIds: string[] }
  | { kind: "show-link"; url: string };

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function folderHref(id: string | null): string {
  return id ? `/media?folder=${encodeURIComponent(id)}` : "/media";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

export function MediaBrowser({
  folders,
  images,
  currentFolderId,
  search,
}: {
  folders: MediaFolderItem[];
  images: MediaImageItem[];
  currentFolderId: string | null;
  search: string;
}) {
  const router = useRouter();
  const canEdit = useCan("edit");
  const canDelete = useCan("delete");
  const [pending, startTransition] = useTransition();
  const [dialog, setDialogState] = useState<DialogState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setDialog = (next: DialogState | null) => {
    setError(null);
    setDialogState(next);
  };
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [upload, setUpload] = useState<{ done: number; total: number } | null>(null);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const searching = search.length > 0;
  const crumbs = useMemo(() => pathTo(folders, currentFolderId), [folders, currentFolderId]);
  const subfolders = searching ? [] : childrenOf(folders, currentFolderId);
  const folderName = (id: string | null) => (id ? (folders.find((f) => f.id === id)?.name ?? ROOT_LABEL) : ROOT_LABEL);

  // Short-lived confirmation ("Link copied").
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2500);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Run a server action; close the dialog on success, show its error otherwise. */
  function run(action: () => Promise<MediaActionResult>, success?: string, after?: () => void) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await action();
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setDialog(null);
        if (success) setNotice(success);
        after?.();
        router.refresh();
      } catch {
        setError("That didn't work. Check your connection and try again.");
      }
    });
  }

  async function uploadFiles(list: FileList | File[]) {
    const files = Array.from(list);
    if (!files.length || !canEdit) return;
    setUploadErrors([]);
    setError(null);
    const errors: string[] = [];
    setUpload({ done: 0, total: files.length });
    for (const [i, file] of files.entries()) {
      // Quick checks first; the server checks the real bytes again.
      if (file.size > MAX_IMAGE_BYTES) errors.push(`${file.name}: ${IMAGE_SIZE_ERROR}`);
      else if (file.type && !isImageContentType(file.type)) errors.push(`${file.name}: ${IMAGE_TYPE_ERROR}`);
      else {
        const form = new FormData();
        form.set("file", file);
        form.set("folderId", currentFolderId ?? "");
        try {
          const result = await uploadMediaAction(form);
          if (!result.ok) errors.push(result.error);
        } catch {
          errors.push(`${file.name}: the upload didn't go through. Check your connection and try again.`);
        }
      }
      setUpload({ done: i + 1, total: files.length });
    }
    setUpload(null);
    setUploadErrors(errors);
    const ok = files.length - errors.length;
    if (ok > 0) setNotice(`Uploaded ${plural(ok, "image")}.`);
    router.refresh();
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Link copied.");
    } catch {
      setDialog({ kind: "show-link", url });
    }
  }

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedIds = images.filter((i) => selected.has(i.id)).map((i) => i.id);
  const busy = pending || upload !== null;

  return (
    <div
      className="relative space-y-4"
      onDragOver={(event) => {
        if (!canEdit || searching || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target || !event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        if (!canEdit || searching) return;
        event.preventDefault();
        setDragging(false);
        void uploadFiles(event.dataTransfer.files);
      }}
    >
      {/* Toolbar: where you are, search, new folder, upload */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Folder" className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
          {searching ? (
            <span className="font-medium text-slate-900">Search results for &ldquo;{search}&rdquo;</span>
          ) : (
            [{ id: null as string | null, name: ROOT_LABEL }, ...crumbs].map((crumb, i, all) => (
              <span key={crumb.id ?? "root"} className="flex min-w-0 items-center gap-1">
                {i > 0 ? <span className="text-slate-400">/</span> : null}
                {i === all.length - 1 ? (
                  <span className="truncate font-medium text-slate-900">{crumb.name}</span>
                ) : (
                  <Link href={folderHref(crumb.id)} className="truncate text-slate-500 hover:text-indigo-600">
                    {crumb.name}
                  </Link>
                )}
              </span>
            ))
          )}
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          <form action="/media" className="flex items-center gap-2">
            <Input name="q" type="search" defaultValue={search} placeholder="Search images" aria-label="Search images" className="w-48" />
          </form>
          {searching ? (
            <Link href={folderHref(currentFolderId)} className="text-sm text-slate-500 hover:text-indigo-600">
              Clear
            </Link>
          ) : null}
          {canEdit && !searching ? (
            <>
              <Button variant="secondary" onClick={() => setDialog({ kind: "new-folder" })} disabled={busy}>
                New folder
              </Button>
              <Button onClick={() => fileInput.current?.click()} disabled={busy}>
                {upload ? `Uploading ${Math.min(upload.done + 1, upload.total)} of ${upload.total}...` : "Upload"}
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept={IMAGE_ACCEPT}
                multiple
                hidden
                onChange={(event) => {
                  const files = event.target.files;
                  if (files) void uploadFiles(files);
                  event.target.value = "";
                }}
              />
            </>
          ) : null}
        </div>
      </div>

      {error && !dialog ? <Alert tone="error" className="py-2">{error}</Alert> : null}
      {uploadErrors.length ? (
        <Alert tone="error">
          <p className="font-medium">{plural(uploadErrors.length, "image")} couldn&apos;t be uploaded:</p>
          <ul className="mt-1 list-disc pl-5">
            {uploadErrors.slice(0, 10).map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {/* Bulk actions for ticked images */}
      {selectedIds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-indigo-50 px-4 py-2 text-sm ring-1 ring-inset ring-indigo-200">
          <span className="font-medium text-indigo-900">{plural(selectedIds.length, "image")} selected</span>
          {canEdit ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "move", imageIds: selectedIds })} disabled={busy}>
              Move
            </Button>
          ) : null}
          {canDelete ? (
            <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "delete-images", imageIds: selectedIds })} disabled={busy}>
              Delete
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : null}

      {subfolders.length === 0 && images.length === 0 ? (
        <EmptyState
          title={searching ? "No images found" : currentFolderId ? "This folder is empty" : "No media yet"}
          description={
            searching
              ? "Try another name."
              : canEdit
                ? "Upload images (PNG, JPEG, GIF or WebP, up to 2 MB each) or drag them here. Then copy an image's link to use it anywhere."
                : "Nothing has been uploaded here yet."
          }
        />
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {subfolders.map((folder) => {
            const inside = subtreeIds(folders, folder.id).length - 1;
            return (
              <div key={folder.id} className="group relative rounded-lg bg-white shadow-sm ring-1 ring-slate-200 hover:ring-indigo-300">
                <Link href={folderHref(folder.id)} className="flex flex-col items-center gap-2 px-3 pt-6 pb-4 text-center">
                  <FolderIcon />
                  <span className="w-full truncate text-sm font-medium text-slate-900" title={folder.name}>
                    {folder.name}
                  </span>
                  <span className="text-xs text-slate-500">
                    {plural(folder.imageCount, "image")}
                    {inside > 0 ? `, ${plural(inside, "folder")}` : ""}
                  </span>
                </Link>
                {canEdit || canDelete ? (
                  <TileMenu label={`Actions for folder ${folder.name}`}>
                    {canEdit ? <MenuItem onClick={() => setDialog({ kind: "rename-folder", folder })}>Rename</MenuItem> : null}
                    {canEdit ? <MenuItem onClick={() => setDialog({ kind: "move", folderId: folder.id })}>Move</MenuItem> : null}
                    {canDelete ? (
                      <MenuItem danger onClick={() => setDialog({ kind: "delete-folder", folder })}>
                        Delete
                      </MenuItem>
                    ) : null}
                  </TileMenu>
                ) : null}
              </div>
            );
          })}

          {images.map((image) => {
            const isSelected = selected.has(image.id);
            return (
              <div
                key={image.id}
                className={cn(
                  "group relative overflow-hidden rounded-lg bg-white shadow-sm ring-1",
                  isSelected ? "ring-2 ring-indigo-500" : "ring-slate-200 hover:ring-indigo-300",
                )}
              >
                <a href={image.path} target="_blank" rel="noreferrer" className="block aspect-square bg-slate-50">
                  {/* eslint-disable-next-line @next/next/no-img-element -- uploaded files, any size */}
                  <img src={image.path} alt={image.name} loading="lazy" className="h-full w-full object-contain" />
                </a>
                {canEdit || canDelete ? (
                  <label className="absolute top-2 left-2 flex h-6 w-6 cursor-pointer items-center justify-center rounded bg-white/90 shadow-sm ring-1 ring-slate-300">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggle(image.id)}
                      aria-label={`Select ${image.name}`}
                      className="h-4 w-4 accent-indigo-600"
                    />
                  </label>
                ) : null}
                <div className="space-y-1 border-t border-slate-100 px-3 py-2">
                  <p className="truncate text-sm font-medium text-slate-900" title={image.name}>
                    {image.name}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {formatSize(image.size)} · {formatDate(new Date(image.uploadedAt))}
                    {searching ? ` · ${folderName(image.folderId)}` : ""}
                  </p>
                  <Button size="sm" variant="secondary" className="w-full" onClick={() => void copyLink(image.url)}>
                    Copy link
                  </Button>
                </div>
                <TileMenu label={`Actions for ${image.name}`}>
                  <MenuItem onClick={() => void copyLink(image.url)}>Copy link</MenuItem>
                  <MenuItem onClick={() => window.open(image.path, "_blank", "noopener")}>Open</MenuItem>
                  {canEdit ? <MenuItem onClick={() => setDialog({ kind: "rename-image", image })}>Rename</MenuItem> : null}
                  {canEdit ? <MenuItem onClick={() => setDialog({ kind: "move", imageIds: [image.id] })}>Move</MenuItem> : null}
                  {canDelete ? (
                    <MenuItem danger onClick={() => setDialog({ kind: "delete-images", imageIds: [image.id] })}>
                      Delete
                    </MenuItem>
                  ) : null}
                </TileMenu>
              </div>
            );
          })}
        </div>
      )}

      {dragging ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg border-2 border-dashed border-indigo-400 bg-indigo-50/80 text-sm font-medium text-indigo-700">
          Drop images to upload them to {folderName(currentFolderId)}
        </div>
      ) : null}

      {notice ? (
        <div role="status" className="fixed right-6 bottom-6 z-30 rounded-md bg-slate-900 px-4 py-2 text-sm text-white shadow-lg">
          {notice}
        </div>
      ) : null}

      {/* Dialogs */}
      {dialog?.kind === "new-folder" ? (
        <NameDialog
          title={`New folder in ${folderName(currentFolderId)}`}
          confirmLabel="Create"
          initial=""
          error={error}
          pending={pending}
          onCancel={() => setDialog(null)}
          onSave={(name) => run(() => createFolderAction(name, currentFolderId), "Folder created.")}
        />
      ) : null}
      {dialog?.kind === "rename-folder" ? (
        <NameDialog
          title="Rename folder"
          confirmLabel="Save"
          initial={dialog.folder.name}
          error={error}
          pending={pending}
          onCancel={() => setDialog(null)}
          onSave={(name) => run(() => renameFolderAction(dialog.folder.id, name), "Folder renamed.")}
        />
      ) : null}
      {dialog?.kind === "rename-image" ? (
        <NameDialog
          title="Rename image"
          confirmLabel="Save"
          initial={dialog.image.name.replace(/\.[a-z0-9]{1,5}$/i, "")}
          hint="The file type ending is kept. The image's link stays the same."
          error={error}
          pending={pending}
          onCancel={() => setDialog(null)}
          onSave={(name) => run(() => renameImageAction(dialog.image.id, name), "Image renamed.")}
        />
      ) : null}
      {dialog?.kind === "move" ? (
        <MoveDialog
          folders={folders}
          movingFolderId={dialog.folderId}
          count={dialog.imageIds?.length ?? 0}
          initial={currentFolderId}
          error={error}
          pending={pending}
          onCancel={() => setDialog(null)}
          onMove={(target) =>
            dialog.folderId
              ? run(() => moveFolderAction(dialog.folderId!, target), `Moved to ${folderName(target)}.`)
              : run(() => moveImagesAction(dialog.imageIds ?? [], target), `Moved to ${folderName(target)}.`, () => setSelected(new Set()))
          }
        />
      ) : null}
      {dialog?.kind === "delete-folder" ? (
        <DeleteFolderDialog
          folder={dialog.folder}
          folders={folders}
          error={error}
          pending={pending}
          onCancel={() => setDialog(null)}
          onDelete={() => run(() => deleteFolderAction(dialog.folder.id), "Folder deleted.")}
        />
      ) : null}
      {dialog?.kind === "delete-images" ? (
        <ConfirmDialog
          open
          title={dialog.imageIds.length === 1 ? "Delete this image?" : `Delete ${plural(dialog.imageIds.length, "image")}?`}
          confirmLabel={pending ? "Deleting..." : "Delete"}
          tone="danger"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            if (pending) return;
            run(() => deleteImagesAction(dialog.imageIds), "Deleted.", () => setSelected(new Set()));
          }}
        >
          <p>This can&apos;t be undone. Emails and websites that use {dialog.imageIds.length === 1 ? "it" : "them"} will show a broken image.</p>
          {error ? <p className="text-red-600">{error}</p> : null}
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "show-link" ? (
        <ConfirmDialog open title="Image link" confirmLabel="Done" onCancel={() => setDialog(null)} onConfirm={() => setDialog(null)}>
          <p>Copy this link:</p>
          <Input readOnly value={dialog.url} onFocus={(event) => event.currentTarget.select()} autoFocus />
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

// --- Dialogs ------------------------------------------------------------------

function NameDialog({
  title,
  confirmLabel,
  initial,
  hint,
  error,
  pending,
  onCancel,
  onSave,
}: {
  title: string;
  confirmLabel: string;
  initial: string;
  hint?: string;
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const save = () => {
    if (!pending && name.trim()) onSave(name);
  };
  return (
    <ConfirmDialog open title={title} confirmLabel={pending ? "Saving..." : confirmLabel} onCancel={onCancel} onConfirm={save}>
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          }
        }}
        maxLength={100}
        aria-label="Name"
        autoFocus
      />
      {error ? <p className="text-xs text-red-600">{error}</p> : hint ? <p className="text-xs text-slate-500">{hint}</p> : null}
    </ConfirmDialog>
  );
}

function MoveDialog({
  folders,
  movingFolderId,
  count,
  initial,
  error,
  pending,
  onCancel,
  onMove,
}: {
  folders: MediaFolderItem[];
  /** Moving a folder (else images). */
  movingFolderId?: string;
  count: number;
  initial: string | null;
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onMove: (target: string | null) => void;
}) {
  const [target, setTarget] = useState(initial ?? "");
  const moving = movingFolderId ? folders.find((f) => f.id === movingFolderId) : undefined;
  const options = flattenTree(folders).filter(({ folder }) => !movingFolderId || canMoveFolder(folders, movingFolderId, folder.id));
  const label = (id: string) =>
    pathTo(folders, id)
      .map((f) => f.name)
      .join(" / ");
  return (
    <ConfirmDialog
      open
      title={moving ? `Move folder "${moving.name}"` : `Move ${plural(count, "image")}`}
      confirmLabel={pending ? "Moving..." : "Move"}
      onCancel={onCancel}
      onConfirm={() => {
        if (!pending) onMove(target || null);
      }}
    >
      <p>Move to:</p>
      <Select value={target} onChange={(event) => setTarget(event.target.value)} aria-label="Move to folder">
        <option value="">{ROOT_LABEL} (top level)</option>
        {options.map(({ folder }) => (
          <option key={folder.id} value={folder.id}>
            {label(folder.id)}
          </option>
        ))}
      </Select>
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </ConfirmDialog>
  );
}

function DeleteFolderDialog({
  folder,
  folders,
  error,
  pending,
  onCancel,
  onDelete,
}: {
  folder: MediaFolderItem;
  folders: MediaFolderItem[];
  error: string | null;
  pending: boolean;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const ids = subtreeIds(folders, folder.id);
  const innerFolders = ids.length - 1;
  const images = folders.filter((f) => ids.includes(f.id)).reduce((sum, f) => sum + f.imageCount, 0);
  const empty = innerFolders === 0 && images === 0;
  return (
    <ConfirmDialog
      open
      title={`Delete folder "${folder.name}"?`}
      confirmLabel={pending ? "Deleting..." : "Delete"}
      tone="danger"
      onCancel={onCancel}
      onConfirm={() => {
        if (!pending) onDelete();
      }}
    >
      {empty ? (
        <p>The folder is empty.</p>
      ) : (
        <p>
          This also deletes everything in it: <strong>{plural(images, "image")}</strong>
          {innerFolders > 0 ? (
            <>
              {" "}
              and <strong>{plural(innerFolders, "folder")}</strong>
            </>
          ) : null}
          . This can&apos;t be undone, and emails that use these images will show broken images.
        </p>
      )}
      {error ? <p className="text-red-600">{error}</p> : null}
    </ConfirmDialog>
  );
}

// --- Small pieces -------------------------------------------------------------

/** "..." button in a tile's top-right corner with a small menu. */
function TileMenu({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={ref} className="absolute top-2 right-2">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex h-7 w-7 items-center justify-center rounded bg-white/90 text-slate-600 shadow-sm ring-1 ring-slate-300 hover:text-slate-900"
      >
        <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden>
          <circle cx="4" cy="10" r="1.6" />
          <circle cx="10" cy="10" r="1.6" />
          <circle cx="16" cy="10" r="1.6" />
        </svg>
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 z-20 mt-1 w-40 overflow-hidden rounded-md bg-white py-1 shadow-lg ring-1 ring-slate-200" onClick={() => setOpen(false)}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function MenuItem({ children, onClick, danger }: { children: ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn("block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-50", danger ? "text-red-600" : "text-slate-700")}
    >
      {children}
    </button>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-12 w-12 text-indigo-400" fill="currentColor" aria-hidden>
      <path d="M3 6.5A2.5 2.5 0 015.5 4h4.1c.7 0 1.3.3 1.8.8L12.8 6H18.5A2.5 2.5 0 0121 8.5v9a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 17.5v-11z" />
    </svg>
  );
}
