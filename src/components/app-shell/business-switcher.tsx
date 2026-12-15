"use client";

import { useRouter } from "next/navigation";
import { useRef, useTransition, type ChangeEvent } from "react";
import { Select } from "@/components/ui/select";
import { switchBusinessAction } from "@/app/(app)/settings/businesses/actions";
import { announceBusinessSwitch } from "./business-guard";

export interface SwitcherBusiness {
  id: string;
  name: string;
  logoUrl: string | null;
}

const ADD = "__add__";

/** Which business the app works in: everything (contacts, campaigns, settings...) belongs to it. */
export function BusinessSwitcher({
  businesses,
  currentId,
  canAdd,
}: {
  businesses: SwitcherBusiness[];
  currentId: string;
  canAdd: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const current = businesses.find((b) => b.id === currentId);

  function changed(e: ChangeEvent<HTMLSelectElement>) {
    const value = e.target.value;
    if (value === currentId) return;
    if (value === ADD) {
      // Put the dropdown back: adding happens on its own page.
      e.target.value = currentId;
      router.push("/settings/businesses/new");
      return;
    }
    const data = new FormData();
    data.set("businessId", value);
    announceBusinessSwitch(value);
    startTransition(() => switchBusinessAction(data));
  }

  if (businesses.length <= 1 && !canAdd) {
    return current ? (
      <div className="flex items-center gap-2 px-5 pb-3">
        <Logo business={current} />
        <span className="truncate text-sm font-medium text-slate-700">{current.name}</span>
      </div>
    ) : null;
  }

  return (
    <form ref={form} className="flex items-center gap-2 px-3 pb-3" aria-busy={pending}>
      {current ? <Logo business={current} /> : null}
      <div className="min-w-0 flex-1">
        <label htmlFor="business-switcher" className="sr-only">
          Business
        </label>
        <Select id="business-switcher" name="businessId" value={currentId} onChange={changed} disabled={pending}>
          {businesses.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
          {canAdd ? <option value={ADD}>+ Add business</option> : null}
        </Select>
      </div>
    </form>
  );
}

function Logo({ business }: { business: SwitcherBusiness }) {
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
      {business.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- own image route
        <img src={business.logoUrl} alt="" className="h-full w-full object-contain" />
      ) : (
        business.name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
