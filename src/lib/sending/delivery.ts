// When each person gets a campaign. Three ways (campaign.delivery):
//
// - "standard" (default, also when missing): everyone at once - now, or at
//   the scheduled time.
// - "timezone": at the scheduled wall-clock time in each person's own time
//   zone ("09:00" = 09:00 in London, 09:00 in Dubai...). The campaign starts
//   at the earliest such moment anywhere; people whose time has already
//   passed by then get it straight away. A person's zone comes from a
//   `timezone` custom field, else their country (a `country` field, or the
//   country we saw when they last opened/clicked), else the campaign's zone.
// - "smart": over the 24 hours after the start, each person at the hour they
//   usually open emails (from their past opens, people only - no bots or
//   Apple's automatic opens). No history = at the start.
//
// Implemented purely by setting each send's `nextAttemptAt` when the queue is
// built: the worker already only sends queued emails whose time has come, and
// a campaign is only "sent" once nothing is left queued.

import { collections } from "@/db";
import type { CampaignDelivery } from "@/db/schema";
import { DEFAULT_TIME_ZONE, isValidTimeZone, zonedLocalToUtc } from "@/lib/schedule";

export const DELIVERY_LABELS: Record<CampaignDelivery, string> = {
  standard: "Everyone at once",
  timezone: "In each person's time zone",
  smart: "Smart sending",
};

export function parseDelivery(value: unknown): CampaignDelivery {
  return value === "timezone" || value === "smart" ? value : "standard";
}

/** The furthest-ahead time zone (UTC+14): where any wall-clock time arrives first. */
const EARLIEST_ZONE = "Etc/GMT-14";

/**
 * When a "timezone" campaign has to start: the moment its wall-clock time is
 * first reached anywhere in the world (never before `now`). Null for a bad time.
 */
export function timezoneCampaignStart(local: string, now: Date = new Date()): Date | null {
  const earliest = zonedLocalToUtc(local, EARLIEST_ZONE);
  if (!earliest) return null;
  return earliest.getTime() < now.getTime() ? now : earliest;
}

/** Main time zone of a country (ISO 3166 alpha-2). Countries spanning several zones use the most populous one. */
export const COUNTRY_TIME_ZONES: Record<string, string> = {
  GB: "Europe/London", IE: "Europe/Dublin", IM: "Europe/Isle_of_Man", JE: "Europe/Jersey", GG: "Europe/Guernsey",
  US: "America/New_York", CA: "America/Toronto", MX: "America/Mexico_City", BR: "America/Sao_Paulo",
  AR: "America/Argentina/Buenos_Aires", CL: "America/Santiago", CO: "America/Bogota", PE: "America/Lima",
  JM: "America/Jamaica", TT: "America/Port_of_Spain",
  FR: "Europe/Paris", DE: "Europe/Berlin", ES: "Europe/Madrid", IT: "Europe/Rome", NL: "Europe/Amsterdam",
  BE: "Europe/Brussels", LU: "Europe/Luxembourg", PT: "Europe/Lisbon", CH: "Europe/Zurich", AT: "Europe/Vienna",
  DK: "Europe/Copenhagen", SE: "Europe/Stockholm", NO: "Europe/Oslo", FI: "Europe/Helsinki", IS: "Atlantic/Reykjavik",
  PL: "Europe/Warsaw", CZ: "Europe/Prague", SK: "Europe/Bratislava", HU: "Europe/Budapest", RO: "Europe/Bucharest",
  BG: "Europe/Sofia", GR: "Europe/Athens", CY: "Asia/Nicosia", MT: "Europe/Malta", HR: "Europe/Zagreb",
  SI: "Europe/Ljubljana", RS: "Europe/Belgrade", UA: "Europe/Kyiv", LT: "Europe/Vilnius", LV: "Europe/Riga",
  EE: "Europe/Tallinn", TR: "Europe/Istanbul", RU: "Europe/Moscow",
  AE: "Asia/Dubai", SA: "Asia/Riyadh", QA: "Asia/Qatar", KW: "Asia/Kuwait", BH: "Asia/Bahrain", OM: "Asia/Muscat",
  IL: "Asia/Jerusalem", JO: "Asia/Amman", LB: "Asia/Beirut", IQ: "Asia/Baghdad", IR: "Asia/Tehran",
  PK: "Asia/Karachi", IN: "Asia/Kolkata", BD: "Asia/Dhaka", LK: "Asia/Colombo", NP: "Asia/Kathmandu",
  AF: "Asia/Kabul", CN: "Asia/Shanghai", HK: "Asia/Hong_Kong", TW: "Asia/Taipei", JP: "Asia/Tokyo",
  KR: "Asia/Seoul", SG: "Asia/Singapore", MY: "Asia/Kuala_Lumpur", TH: "Asia/Bangkok", VN: "Asia/Ho_Chi_Minh",
  PH: "Asia/Manila", ID: "Asia/Jakarta",
  AU: "Australia/Sydney", NZ: "Pacific/Auckland",
  ZA: "Africa/Johannesburg", NG: "Africa/Lagos", GH: "Africa/Accra", KE: "Africa/Nairobi", EG: "Africa/Cairo",
  MA: "Africa/Casablanca", ET: "Africa/Addis_Ababa", UG: "Africa/Kampala", TZ: "Africa/Dar_es_Salaam",
  ZW: "Africa/Harare", ZM: "Africa/Lusaka",
};

/** What we know about a contact for picking their time zone. */
export interface ZoneHints {
  /** Custom fields: `timezone` / `time_zone` (IANA) and `country` (code) are used when present. */
  fields?: Record<string, string> | null;
  /** Country code seen on their latest open/click. */
  country?: string | null;
}

/** The contact's IANA time zone, or `fallback`. */
export function contactTimeZone(hints: ZoneHints, fallback: string): string {
  const fields = hints.fields ?? {};
  for (const key of ["timezone", "time_zone", "timeZone"]) {
    const tz = fields[key]?.trim();
    if (tz && tz.includes("/") && isValidTimeZone(tz)) return tz;
  }
  const country = (fields.country ?? hints.country ?? "").trim().toUpperCase();
  const tz = /^[A-Z]{2}$/.test(country) ? COUNTRY_TIME_ZONES[country] : undefined;
  return tz ?? (isValidTimeZone(fallback) ? fallback : DEFAULT_TIME_ZONE);
}

/** "timezone" delivery: `local` in the contact's zone, but never before `start`. */
export function timezoneSendTime(local: string, timeZone: string, start: Date): Date {
  const at = zonedLocalToUtc(local, timeZone);
  return at && at.getTime() > start.getTime() ? at : start;
}

/** Small stable hash, to spread people over the minutes of their hour. */
function minuteFor(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return h % 60;
}

/**
 * "smart" delivery: the first moment at or after `start` (within 24 hours)
 * on the person's usual open hour (UTC), at a minute picked from `key` so
 * people with the same hour don't all go at once. No usual hour = `start`.
 */
export function smartSendTime(start: Date, usualHourUtc: number | null | undefined, key: string): Date {
  if (usualHourUtc === null || usualHourUtc === undefined || usualHourUtc < 0 || usualHourUtc > 23) return start;
  const at = new Date(start);
  at.setUTCHours(usualHourUtc, minuteFor(key), 0, 0);
  if (at.getTime() < start.getTime()) at.setUTCDate(at.getUTCDate() + 1);
  return at;
}

/**
 * Hour of day (UTC, 0-23) at which each contact most often opened an email
 * (people only: suspected bots and Apple's automatic opens are left out).
 * Contacts without any such open are missing from the map.
 */
export async function usualOpenHours(contactIds: string[]): Promise<Map<string, number>> {
  if (contactIds.length === 0) return new Map();
  const { sends } = await collections();
  const rows = await sends
    .aggregate<{ _id: string; hour: number }>([
      {
        $match: {
          contactId: { $in: contactIds },
          openedAt: { $ne: null },
          $expr: { $gt: [{ $subtract: [{ $ifNull: ["$openCount", 0] }, { $ifNull: ["$botOpenCount", 0] }] }, 0] },
        },
      },
      { $group: { _id: { c: "$contactId", h: { $hour: "$openedAt" } }, n: { $sum: 1 }, last: { $max: "$openedAt" } } },
      // Most opens wins; a tie goes to the most recent.
      { $sort: { n: -1, last: -1 } },
      { $group: { _id: "$_id.c", hour: { $first: "$_id.h" } } },
    ])
    .toArray();
  return new Map(rows.map((r) => [r._id, r.hour]));
}

/**
 * Country seen on each contact's latest open or click (from the hosting
 * proxy's country header), for contacts that don't have `country` stored yet.
 */
export async function lastSeenCountries(contactIds: string[]): Promise<Map<string, string>> {
  if (contactIds.length === 0) return new Map();
  const { sends, opens } = await collections();
  const engaged = await sends
    .find({ contactId: { $in: contactIds }, openedAt: { $ne: null } }, { projection: { _id: 1, contactId: 1 } })
    .sort({ openedAt: -1 })
    .limit(contactIds.length * 5)
    .toArray();
  if (engaged.length === 0) return new Map();
  const contactOf = new Map(engaged.map((s) => [s._id, s.contactId]));
  const rows = await opens
    .find(
      { sendId: { $in: [...contactOf.keys()] }, country: { $nin: [null, ""] }, suspectedBot: { $ne: true } },
      { projection: { sendId: 1, country: 1 } },
    )
    .sort({ createdAt: -1 })
    .toArray();
  const out = new Map<string, string>();
  for (const r of rows) {
    const contactId = contactOf.get(r.sendId);
    if (contactId && r.country && !out.has(contactId)) out.set(contactId, r.country);
  }
  return out;
}
