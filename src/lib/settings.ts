import { randomBytes } from "node:crypto";
import { globalCollections, newBusinessDefaults } from "@/db";
import type { BusinessDoc, BusinessSmtp } from "@/db/schema";
import { currentBusinessId, currentBusinessIdOrNull } from "./business-context";

// App-wide settings (website address, secrets) live in one MongoDB document
// ({ _id: "app" }); sender, email server and limits live on each business
// (businesses collection). Both the web app and the worker read them through
// getSettings(), cached for a few seconds, so changes apply without a restart.

export type SmtpSettings = BusinessSmtp;

/**
 * Settings the app works with: the app-wide website address plus the current
 * business's sender, email server and limits (src/lib/business-context.ts).
 */
export interface AppSettings {
  /** Public URL of this app, used in tracking + unsubscribe links. Same for every business. */
  appUrl: string;
  /** The business these settings belong to (null before the first business exists). */
  businessId: string | null;
  businessName: string;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  /** Postal address shown in email footers (required by anti-spam laws). */
  companyAddress: string;
  /** Add an unsubscribe footer to emails whose design has no {{unsubscribe_url}} link. */
  unsubscribeFooter: boolean;
  /** Default time zone for scheduling (IANA). */
  timeZone: string;
  /** Max emails the worker sends per second. */
  sendRatePerSecond: number;
  /** Max emails per calendar day (UTC) across campaigns + automations. 0 = no limit. Use it to warm up a new domain. */
  dailySendLimit: number;
  /** Auto-pause a sending campaign when its bounce rate (%) goes above this. 0 = off. */
  bouncePauseRate: number;
  smtp: SmtpSettings;
}

/** The app-wide settings document ({ _id: "app" }). Sender, email server and limits live on each business. */
export interface SettingsDoc {
  _id: "app";
  appUrl?: string;
  /** Signs sessions and public links. Generated on first use. */
  authSecret?: string;
  /** Secret in bounce/complaint webhook URLs. Generated on first use. */
  webhookSecret?: string;
  /** Set once existing data was moved into the first business (src/db/index.ts). */
  businessesMigratedAt?: Date;
  // Before businesses existed these lived here; read once by the migration only.
  fromName?: string;
  fromEmail?: string;
  replyTo?: string;
  companyAddress?: string;
  unsubscribeFooter?: boolean;
  sendRatePerSecond?: number;
  dailySendLimit?: number;
  bouncePauseRate?: number;
  smtp?: Partial<SmtpSettings>;
  updatedAt?: Date;
}

export const DEFAULT_APP_URL = "http://localhost:3000";

export const DEFAULT_SETTINGS: AppSettings = {
  appUrl: DEFAULT_APP_URL,
  businessId: null,
  businessName: "",
  ...pickBusinessSettings({ ...newBusinessDefaults(), name: "" }),
};

const CACHE_MS = 5_000;
const globalForSettings = globalThis as unknown as {
  settingsCache?: Map<string, { value: AppSettings; at: number }>;
  authSecret?: string;
};

type BusinessSettingsPart = Omit<AppSettings, "appUrl" | "businessId" | "businessName">;

function pickBusinessSettings(b: Omit<BusinessDoc, "_id" | "createdAt" | "updatedAt">): BusinessSettingsPart {
  const d = newBusinessDefaults();
  return {
    fromName: b.fromName ?? d.fromName,
    fromEmail: b.fromEmail ?? d.fromEmail,
    replyTo: b.replyTo ?? d.replyTo,
    companyAddress: b.companyAddress ?? d.companyAddress,
    unsubscribeFooter: b.unsubscribeFooter ?? d.unsubscribeFooter,
    timeZone: b.timeZone || d.timeZone,
    sendRatePerSecond: b.sendRatePerSecond ?? d.sendRatePerSecond,
    dailySendLimit: b.dailySendLimit ?? d.dailySendLimit,
    bouncePauseRate: b.bouncePauseRate ?? d.bouncePauseRate,
    smtp: { ...d.smtp, ...stripUndefined(b.smtp ?? {}) },
  };
}

/** Pure: the settings for one business (or defaults when there is none yet). */
export function mergeSettings(app: Pick<SettingsDoc, "appUrl"> | null, business: BusinessDoc | null): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    appUrl: app?.appUrl?.trim() || DEFAULT_APP_URL,
    ...(business ? { businessId: business._id, businessName: business.name, ...pickBusinessSettings(business) } : {}),
  };
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** The business used when no business is selected (password emails, worker start-up): the oldest one. */
async function fallbackBusiness(): Promise<BusinessDoc | null> {
  const { businesses } = await globalCollections();
  return businesses.find({}).sort({ createdAt: 1, _id: 1 }).limit(1).next();
}

/**
 * Settings of the current business (cached for a few seconds). Without a
 * selected business (public password pages, worker start-up) the oldest
 * business is used.
 */
export async function getSettings(): Promise<AppSettings> {
  return getSettingsFor(await currentBusinessIdOrNull());
}

/** Settings of one business; null = the oldest business. */
export async function getSettingsFor(businessId: string | null): Promise<AppSettings> {
  const key = businessId ?? "";
  const cache = (globalForSettings.settingsCache ??= new Map());
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const { settings, businesses } = await globalCollections();
  const [app, business] = await Promise.all([
    settings.findOne({ _id: "app" }, { projection: { appUrl: 1 } }),
    businessId ? businesses.findOne({ _id: businessId }) : fallbackBusiness(),
  ]);
  const value = mergeSettings(app, business);
  cache.set(key, { value, at: Date.now() });
  return value;
}

/** The app-wide website address (no business needed). */
export async function getAppUrl(): Promise<string> {
  return (await getSettingsFor(null)).appUrl;
}

export type SettingsPatch = Partial<Omit<AppSettings, "smtp" | "businessId" | "businessName">> & { smtp?: Partial<SmtpSettings> };

/**
 * Save settings: `appUrl` app-wide, everything else on the current business.
 * Pass `businessId` to change another business than the current one.
 */
export async function updateSettings(patch: SettingsPatch, businessId?: string): Promise<AppSettings> {
  const { settings, businesses } = await globalCollections();
  const now = new Date();
  const { appUrl, smtp, ...rest } = patch;
  if (appUrl !== undefined) {
    await settings.updateOne(
      { _id: "app" },
      { $set: { appUrl: String(appUrl).trim().replace(/\/+$/, ""), updatedAt: now } },
      { upsert: true },
    );
  }
  const $set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) if (value !== undefined) $set[key] = value;
  for (const [key, value] of Object.entries(smtp ?? {})) if (value !== undefined) $set[`smtp.${key}`] = value;
  const id = businessId ?? (Object.keys($set).length ? await currentBusinessId() : await currentBusinessIdOrNull());
  if (Object.keys($set).length && id) {
    await businesses.updateOne({ _id: id }, { $set: { ...$set, updatedAt: now } });
  }
  invalidateSettingsCache();
  return getSettingsFor(id ?? null);
}

export function invalidateSettingsCache(): void {
  globalForSettings.settingsCache = undefined;
}

/** No SMTP server configured: emails go to data/outbox. */
export function isDevMailer(settings: AppSettings): boolean {
  return !settings.smtp.host.trim();
}

/** Secret for sessions + signed links: AUTH_SECRET env if set, else generated once and stored. */
export async function getAuthSecret(): Promise<string> {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  if (globalForSettings.authSecret) return globalForSettings.authSecret;

  const { settings } = await globalCollections();
  let doc = await settings.findOne({ _id: "app" }, { projection: { authSecret: 1 } });
  if (!doc?.authSecret) {
    const generated = randomBytes(32).toString("hex");
    // Only set it if nobody else did in the meantime (web app + worker race).
    await settings.updateOne(
      { _id: "app", authSecret: { $exists: false } },
      { $set: { authSecret: generated } },
      { upsert: true },
    ).catch(() => {}); // duplicate _id on a lost upsert race: the other writer won
    doc = await settings.findOne({ _id: "app" }, { projection: { authSecret: 1 } });
  }
  if (!doc?.authSecret) throw new Error("Could not create the auth secret");
  globalForSettings.authSecret = doc.authSecret;
  return doc.authSecret;
}

/** Secret token that provider webhooks (bounces/complaints) must include. Generated once and stored. */
export async function getWebhookSecret(): Promise<string> {
  const { settings } = await globalCollections();
  let doc = await settings.findOne({ _id: "app" }, { projection: { webhookSecret: 1 } });
  if (!doc?.webhookSecret) {
    await settings
      .updateOne(
        { _id: "app", webhookSecret: { $exists: false } },
        { $set: { webhookSecret: randomBytes(24).toString("hex") } },
        { upsert: true },
      )
      .catch(() => {});
    doc = await settings.findOne({ _id: "app" }, { projection: { webhookSecret: 1 } });
  }
  if (!doc?.webhookSecret) throw new Error("Could not create the webhook secret");
  return doc.webhookSecret;
}
