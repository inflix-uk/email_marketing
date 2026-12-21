// Pure helpers for the Media library's folder tree. Client-safe (no database).

export interface FolderNode {
  id: string;
  name: string;
  parentId: string | null;
}

export const FOLDER_NAME_MAX = 80;

export type NameCheck = { ok: true; name: string } | { ok: false; error: string };

/** Trimmed, single-spaced folder name, or why it can't be used. */
export function cleanFolderName(raw: unknown): NameCheck {
  const name = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return { ok: false, error: "Enter a folder name." };
  if (name.length > FOLDER_NAME_MAX) return { ok: false, error: `Keep the name under ${FOLDER_NAME_MAX} characters.` };
  if (/[\\/]/.test(name)) return { ok: false, error: "A folder name can't contain / or \\." };
  return { ok: true, name };
}

/** Key that makes sibling names unique regardless of case. */
export function folderNameKey(name: string): string {
  return name.toLocaleLowerCase("en-GB");
}

/** Folders directly inside `parentId` (null = top level), sorted by name. */
export function childrenOf<T extends FolderNode>(folders: readonly T[], parentId: string | null): T[] {
  return folders
    .filter((f) => f.parentId === parentId)
    .sort((a, b) => a.name.localeCompare(b.name, "en-GB", { sensitivity: "base", numeric: true }));
}

/** Ids of `id` and every folder below it. */
export function subtreeIds(folders: readonly FolderNode[], id: string): string[] {
  const byParent = new Map<string, string[]>();
  for (const f of folders) {
    if (f.parentId) byParent.set(f.parentId, [...(byParent.get(f.parentId) ?? []), f.id]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const next = stack.pop()!;
    if (seen.has(next)) continue; // corrupt data with a cycle: don't loop forever
    seen.add(next);
    out.push(next);
    stack.push(...(byParent.get(next) ?? []));
  }
  return out;
}

/** The folders from the top level down to `id` (empty for the top level or an unknown id). */
export function pathTo<T extends FolderNode>(folders: readonly T[], id: string | null): T[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: T[] = [];
  const seen = new Set<string>();
  let current = id ? byId.get(id) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    out.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return out;
}

/** Can folder `id` be moved into `targetId` (null = top level)? Not into itself or anything below it. */
export function canMoveFolder(folders: readonly FolderNode[], id: string, targetId: string | null): boolean {
  if (targetId === null) return true;
  return !subtreeIds(folders, id).includes(targetId);
}

/** Every folder in tree order with its depth, for "Move to" pickers. */
export function flattenTree<T extends FolderNode>(folders: readonly T[]): { folder: T; depth: number }[] {
  const out: { folder: T; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of childrenOf(folders, parentId)) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      out.push({ folder, depth });
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
