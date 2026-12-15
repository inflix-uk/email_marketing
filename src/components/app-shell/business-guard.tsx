"use client";

import { useEffect } from "react";

// The business is per browser (a cookie), so switching in one tab changes it
// for every tab. A tab still showing the old business must not save into the
// new one: as soon as it notices the switch (message from the other tab,
// coming back to the tab, or a form being sent) it reloads into the new
// business instead.

const CHANNEL = "inflix-business";
const COOKIE = "business";

/** This tab is switching business itself (its own redirect follows): don't treat it as stale. */
let switchingHere = false;

function cookieBusiness(): string | null {
  const match = document.cookie.split("; ").find((part) => part.startsWith(`${COOKIE}=`));
  return match ? decodeURIComponent(match.slice(COOKIE.length + 1)) : null;
}

/** Tell other tabs that this browser now works in another business. */
export function announceBusinessSwitch(businessId: string): void {
  switchingHere = true;
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(businessId);
    channel.close();
  } catch {
    // Old browser without BroadcastChannel: the focus / submit checks still apply.
  }
}

export function BusinessGuard({ businessId }: { businessId: string }) {
  useEffect(() => {
    // The page was drawn for `businessId`; a different cookie means another tab switched.
    switchingHere = false;
    const stale = () => {
      if (switchingHere) return false;
      const now = cookieBusiness();
      return now !== null && now !== businessId;
    };
    // A full reload on purpose: every bit of client state belongs to the old business.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    const leave = () => window.location.assign("/campaigns");
    const check = () => {
      if (stale()) leave();
    };
    // Block saving into the wrong business: catch the submit before React's handlers.
    const onSubmit = (e: Event) => {
      const form = e.target instanceof HTMLFormElement ? e.target : null;
      if (form?.dataset.businessSwitch !== undefined && !stale()) {
        // A "Switch" button on this page: tell the other tabs, then let it run.
        const id = new FormData(form).get("businessId");
        if (typeof id === "string") announceBusinessSwitch(id);
        return;
      }
      if (!stale()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      leave();
    };

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (e) => {
        if (e.data !== businessId) leave();
      };
    } catch {
      channel = null;
    }
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    document.addEventListener("submit", onSubmit, true);
    const timer = window.setInterval(check, 3000);
    return () => {
      channel?.close();
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      document.removeEventListener("submit", onSubmit, true);
      window.clearInterval(timer);
    };
  }, [businessId]);
  return null;
}
