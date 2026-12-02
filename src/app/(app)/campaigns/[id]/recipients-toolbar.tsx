"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { useCan } from "@/components/role-context";
import { Button, SubmitButton } from "@/components/ui/button";
import { Alert, Field, Input, Select } from "@/components/ui/form";
import { formatNumber } from "@/lib/utils";
import { copyRecipientsToListAction, type ActionState } from "../actions";

export interface GroupOption {
  value: string;
  label: string;
  count: number;
  href: string;
}

/**
 * Subscriber activity toolbar: pick a group (Opened, Clicked, Unopened...)
 * from a dropdown, then "Actions" works on exactly that group - copy it to a
 * list or download it as CSV.
 */
export function RecipientsToolbar({
  campaignId,
  groups,
  current,
  search,
  hideBots,
  exportHref,
  lists,
  total,
}: {
  campaignId: string;
  groups: GroupOption[];
  current: string;
  search: string;
  hideBots: boolean;
  /** Export URL for the current group + search (without a format). */
  exportHref: string;
  lists: { id: string; name: string }[];
  /** People in the current group (with the search applied). */
  total: number;
}) {
  const router = useRouter();
  const canExport = useCan("export");
  const canEdit = useCan("edit");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [listId, setListId] = useState(lists[0]?.id ?? "__new");
  const [state, action] = useActionState<ActionState, FormData>(copyRecipientsToListAction.bind(null, campaignId), {});

  // Close the menu on an outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const currentGroup = groups.find((g) => g.value === current);
  const groupName = currentGroup && current !== "all" ? currentGroup.label.toLowerCase() : "everyone";
  const withFormat = (format: string | null) =>
    format ? `${exportHref}${exportHref.includes("?") ? "&" : "?"}format=${format}` : exportHref;
  const hasActions = canExport || canEdit;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-56">
        <Select
          aria-label="Show"
          value={current}
          onChange={(e) => {
            const target = groups.find((g) => g.value === e.target.value);
            if (target) router.push(target.href, { scroll: false });
          }}
        >
          {groups.map((g) => (
            <option key={g.value} value={g.value}>
              {`${g.label}: ${formatNumber(g.count)}`}
            </option>
          ))}
        </Select>
      </div>

      {hasActions ? (
        <div ref={menuRef} className="relative">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={total === 0}
            title={total === 0 ? "Nobody in this group" : undefined}
            onClick={() => setMenuOpen((v) => !v)}
          >
            Actions
            <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden>
              <path d="M5.3 7.3a1 1 0 0 1 1.4 0L10 10.6l3.3-3.3a1 1 0 1 1 1.4 1.4l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 0 1 0-1.4z" />
            </svg>
          </Button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute right-0 z-20 mt-1 w-56 overflow-hidden rounded-md bg-white py-1 text-sm shadow-lg ring-1 ring-slate-200"
            >
              {canEdit ? (
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full px-3 py-2 text-left text-slate-700 hover:bg-slate-50"
                  onClick={() => {
                    setMenuOpen(false);
                    dialogRef.current?.showModal();
                  }}
                >
                  Copy to list...
                </button>
              ) : null}
              {canExport ? (
                <>
                  <a
                    role="menuitem"
                    href={withFormat(null)}
                    download
                    className="block px-3 py-2 text-slate-700 hover:bg-slate-50"
                    onClick={() => setMenuOpen(false)}
                  >
                    Export CSV
                  </a>
                  <a
                    role="menuitem"
                    href={withFormat("excel")}
                    download
                    className="block px-3 py-2 text-slate-700 hover:bg-slate-50"
                    onClick={() => setMenuOpen(false)}
                  >
                    Export CSV for Excel
                  </a>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-lg bg-white p-0 text-left shadow-xl ring-1 ring-slate-200 backdrop:bg-slate-900/40"
      >
        <form action={action} className="space-y-4 p-6">
          <h2 id={titleId} className="text-base font-semibold text-slate-900">
            Copy {groupName} to a list
          </h2>
          <p className="text-sm text-slate-600">
            {formatNumber(total)} {total === 1 ? "person" : "people"}
            {search ? " matching your search" : ""}. Their subscription status doesn&apos;t change.
          </p>
          <input type="hidden" name="filter" value={current} />
          <input type="hidden" name="q" value={search} />
          {hideBots ? <input type="hidden" name="bots" value="hide" /> : null}
          <Field label="List">
            <Select name="listId" value={listId} onChange={(e) => setListId(e.target.value)}>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
              <option value="__new">+ New list</option>
            </Select>
          </Field>
          {listId === "__new" ? (
            <Field label="New list name">
              <Input name="newListName" maxLength={100} required placeholder={`e.g. ${currentGroup?.label ?? "Opened"} - campaign`} />
            </Field>
          ) : null}
          {state.error ? <Alert tone="error">{state.error}</Alert> : null}
          {state.ok && state.message ? <Alert tone="success">{state.message}</Alert> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => dialogRef.current?.close()}>
              Close
            </Button>
            <SubmitButton pendingText="Copying...">Copy</SubmitButton>
          </div>
        </form>
      </dialog>
    </div>
  );
}
