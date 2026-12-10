"use client";

import { createPortal } from "react-dom";
import { startTransition, useActionState, useEffect, useId, useRef, useState } from "react";
import { Button, SubmitButton } from "@/components/ui/button";
import { Alert, Input } from "@/components/ui/form";
import { useCan } from "@/components/role-context";
import { cn } from "@/lib/utils";
import {
  archiveCampaign,
  bulkCampaigns,
  deleteCampaignInList,
  duplicateCampaign,
  moveCampaign,
  renameCampaign,
  resendCampaign,
  restoreCampaign,
  type ActionState,
} from "../actions";

export const BULK_FORM_ID = "campaign-bulk";

function FolderInput({ folders, defaultValue, listId }: { folders: string[]; defaultValue?: string; listId: string }) {
  return (
    <>
      <Input name="folder" defaultValue={defaultValue} maxLength={60} placeholder="Folder name" list={listId} aria-label="Folder name" />
      <datalist id={listId}>
        {folders.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
    </>
  );
}

type MenuView = "menu" | "rename" | "move" | "delete";

const ICONS: Record<string, string> = {
  rename: "M4 20h4L18.5 9.5a2.1 2.1 0 0 0-4-4L4 16v4zM13.5 6.5l4 4",
  copy: "M8 8h11v11H8zM5 16V5h11",
  newSubs: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  nonOpeners: "M3 6h18v12H3zM3 7l9 6 9-6",
  download: "M12 4v11m0 0-4-4m4 4 4-4M5 20h14",
  print: "M7 9V4h10v5M7 17H5v-7h14v7h-2M7 14h10v6H7z",
  archive: "M3 5h18v4H3zM5 9v10h14V9M10 13h4",
  folder: "M3 6h6l2 2h10v11H3z",
  delete: "M5 7h14M10 7V4h4v3M6 7l1 13h10l1-13",
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

const itemClass = "flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none disabled:opacity-50";

/**
 * "More" on a campaign row: a dropdown with Rename, Copy to drafts, Resend to new
 * subscribers / non openers, Download report, Print report, Archive, Move to
 * folder and Delete (the ones that fit the campaign's status).
 */
export function CampaignMoreMenu({
  campaignId,
  name,
  status,
  archived,
  canArchive,
  canDelete,
  folder,
  folders,
}: {
  campaignId: string;
  name: string;
  status: string;
  archived: boolean;
  canArchive: boolean;
  /** Drafts and finished campaigns; scheduled or sending ones must be stopped first. */
  canDelete: boolean;
  folder: string | null;
  folders: string[];
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<MenuView>("menu");
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number }>({ right: 0 });
  const listId = useId();
  const close = () => {
    setOpen(false);
    setView("menu");
  };
  /** Runs an action and closes the menu when it worked. */
  const closing = async (result: Promise<ActionState>) => {
    const r = await result;
    if (r.ok) close();
    return r;
  };
  const [renameState, renameAction] = useActionState<ActionState, FormData>((prev, fd) => closing(renameCampaign(campaignId, prev, fd)), {});
  const [actionState, runAction, actionPending] = useActionState<ActionState, () => Promise<ActionState>>((_prev, run) => closing(run()), {});
  const [running, setRunning] = useState<string | null>(null);
  const actionItem = (key: string, icon: keyof typeof ICONS, label: string, pendingText: string, run: () => Promise<ActionState>) => (
    <button
      type="button"
      role="menuitem"
      className={itemClass}
      disabled={actionPending}
      onClick={() => {
        setRunning(key);
        startTransition(() => runAction(run));
      }}
    >
      <Icon name={icon} />
      {actionPending && running === key ? pendingText : label}
    </button>
  );
  const [moveState, moveAction] = useActionState<ActionState, FormData>((prev, fd) => closing(moveCampaign(campaignId, prev, fd)), {});
  const [deleteState, deleteAction] = useActionState<ActionState, FormData>(() => closing(deleteCampaignInList(campaignId)), {});
  const mayDelete = useCan("delete") && canDelete;
  const mayExport = useCan("export");
  const hasReport = status !== "draft" && status !== "scheduled";
  const sent = status === "sent";
  const error = renameState.error ?? actionState.error ?? moveState.error ?? deleteState.error;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !buttonRef.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        buttonRef.current?.focus();
      }
    };
    const onMove = () => close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open]);

  const toggle = () => {
    if (open) return close();
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) {
      const right = window.innerWidth - r.right;
      // Open upwards when the row is near the bottom of the screen.
      setPos(window.innerHeight - r.bottom < 380 && r.top > 380 ? { bottom: window.innerHeight - r.top + 4, right } : { top: r.bottom + 4, right });
    }
    setOpen(true);
  };

  return (
    <>
      <Button ref={buttonRef} type="button" variant="ghost" size="sm" className="relative z-10" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        More
      </Button>
      {open ? createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${name}`}
          style={{ position: "fixed", top: pos.top, bottom: pos.bottom, right: pos.right }}
          className="z-50 w-64 rounded-lg bg-white p-1.5 text-left shadow-xl ring-1 ring-slate-200"
        >
          {error ? (
            <div className="p-1.5">
              <Alert tone="error">{error}</Alert>
            </div>
          ) : null}
          {view === "menu" ? (
            <>
              <button type="button" role="menuitem" className={itemClass} onClick={() => setView("rename")}>
                <Icon name="rename" />
                Rename
              </button>
              {actionItem("copy", "copy", "Copy to drafts", "Copying...", () => duplicateCampaign(campaignId))}
              {sent ? (
                <>
                  {actionItem("new", "newSubs", "Resend to new subscribers", "Finding people...", () => resendCampaign(campaignId, "new"))}
                  {actionItem("nonOpeners", "nonOpeners", "Resend to non openers", "Finding people...", () => resendCampaign(campaignId, "not_opened"))}
                </>
              ) : null}
              {hasReport && mayExport ? (
                <a role="menuitem" className={itemClass} href={`/api/campaigns/${campaignId}/export?format=excel`} onClick={close}>
                  <Icon name="download" />
                  Download report
                </a>
              ) : null}
              {hasReport ? (
                <a role="menuitem" className={itemClass} href={`/campaigns/${campaignId}?print=1`} target="_blank" rel="noopener" onClick={close}>
                  <Icon name="print" />
                  Print report
                </a>
              ) : null}
              <div className="my-1 border-t border-slate-100" />
              {archived || canArchive ? (
                actionItem("archive", "archive", archived ? "Restore" : "Archive", archived ? "Restoring..." : "Archiving...", () =>
                  archived ? restoreCampaign(campaignId) : archiveCampaign(campaignId),
                )
              ) : null}
              <button type="button" role="menuitem" className={itemClass} onClick={() => setView("move")}>
                <Icon name="folder" />
                Move to folder
              </button>
              {mayDelete ? (
                <button type="button" role="menuitem" className={cn(itemClass, "text-red-600 hover:bg-red-50 focus:bg-red-50")} onClick={() => setView("delete")}>
                  <Icon name="delete" />
                  Delete
                </button>
              ) : null}
            </>
          ) : null}
          {view === "rename" ? (
            <form action={renameAction} className="space-y-2 p-2">
              <p className="text-sm font-medium text-slate-900">Rename</p>
              <Input name="name" defaultValue={name} maxLength={200} aria-label="Campaign name" autoFocus required />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setView("menu")}>
                  Back
                </Button>
                <SubmitButton size="sm" pendingText="Saving...">
                  Save
                </SubmitButton>
              </div>
            </form>
          ) : null}
          {view === "move" ? (
            <form action={moveAction} className="space-y-2 p-2">
              <p className="text-sm font-medium text-slate-900">Move to folder</p>
              <FolderInput folders={folders} defaultValue={folder ?? ""} listId={listId} />
              <p className="text-xs text-slate-500">Leave empty to take it out of its folder.</p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setView("menu")}>
                  Back
                </Button>
                <SubmitButton size="sm" pendingText="Moving...">
                  Move
                </SubmitButton>
              </div>
            </form>
          ) : null}
          {view === "delete" ? (
            <form action={deleteAction} className="space-y-2 p-2">
              <p className="text-sm text-red-900">Delete this campaign? Its results are deleted too. Your contacts stay as they are.</p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={() => setView("menu")}>
                  Keep it
                </Button>
                <SubmitButton variant="danger" size="sm" pendingText="Deleting...">
                  Delete
                </SubmitButton>
              </div>
            </form>
          ) : null}
        </div>,
        document.body,
      ) : null}
    </>
  );
}

function bulkBoxes(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="ids"][form="${BULK_FORM_ID}"]`)];
}

/** Header checkbox: select every campaign on this page. */
export function SelectAllCampaigns() {
  return (
    <input
      type="checkbox"
      data-bulk-all=""
      aria-label="Select all on this page"
      className="relative z-10 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
      onChange={(e) => {
        for (const box of bulkBoxes()) {
          box.checked = e.currentTarget.checked;
          box.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }}
    />
  );
}

/** Appears when campaigns are ticked: Duplicate / Archive (or Restore) / Move to folder / Delete. */
export function BulkBar({ archivedTab, folders }: { archivedTab: boolean; folders: string[] }) {
  const [count, setCount] = useState(0);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const mayDelete = useCan("delete");
  const listId = useId();
  const [state, formAction] = useActionState<ActionState, FormData>(async (prev, formData) => {
    const result = await bulkCampaigns(prev, formData);
    setConfirmingDelete(false);
    if (result.ok) {
      for (const box of bulkBoxes()) box.checked = false;
      for (const all of document.querySelectorAll<HTMLInputElement>("input[data-bulk-all]")) all.checked = false;
      setCount(0);
    }
    return result;
  }, {});

  useEffect(() => {
    const onChange = (event: Event) => {
      const target = event.target as HTMLInputElement | null;
      if (target?.name === "ids" && target.getAttribute("form") === BULK_FORM_ID) {
        setCount(bulkBoxes().filter((b) => b.checked).length);
        setConfirmingDelete(false);
      }
    };
    document.addEventListener("change", onChange);
    return () => document.removeEventListener("change", onChange);
  }, []);

  const message = state.error ? <Alert tone="error">{state.error}</Alert> : state.ok && state.message ? <Alert tone="success">{state.message}</Alert> : null;

  return (
    <form id={BULK_FORM_ID} action={formAction} className={count || message ? "mb-3 space-y-2" : "hidden"}>
      {message}
      {count > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-indigo-50 px-4 py-2.5 ring-1 ring-inset ring-indigo-200">
          <span className="mr-2 text-sm font-medium text-indigo-900">{count} selected</span>
          <SubmitButton name="intent" value="duplicate" variant="secondary" size="sm" pendingText="Working...">
            Duplicate
          </SubmitButton>
          <SubmitButton name="intent" value={archivedTab ? "restore" : "archive"} variant="secondary" size="sm" pendingText="Working...">
            {archivedTab ? "Restore" : "Archive"}
          </SubmitButton>
          <span className="flex items-center gap-2">
            <span className="w-44">
              <FolderInput folders={folders} listId={listId} />
            </span>
            <SubmitButton name="intent" value="move" variant="secondary" size="sm" pendingText="Working...">
              Move to folder
            </SubmitButton>
          </span>
          {mayDelete ? (
            confirmingDelete ? (
              <span className="flex flex-wrap items-center gap-2 rounded-md bg-red-50 px-3 py-1.5 ring-1 ring-inset ring-red-200">
                <span className="text-sm text-red-900">
                  Delete {count} {count === 1 ? "campaign" : "campaigns"} and their results?
                </span>
                <SubmitButton name="intent" value="delete" variant="danger" size="sm" pendingText="Deleting...">
                  Delete
                </SubmitButton>
                <Button type="button" variant="secondary" size="sm" onClick={() => setConfirmingDelete(false)}>
                  Keep
                </Button>
              </span>
            ) : (
              <Button type="button" variant="ghost" size="sm" className="text-red-600 hover:text-red-700" onClick={() => setConfirmingDelete(true)}>
                Delete
              </Button>
            )
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
