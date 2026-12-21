import type { Role } from "@/lib/permissions";
// MongoDB document shapes. Every document uses a string UUID as `_id`
// (newId()), so ids in URLs and forms are plain strings. Data-access code
// returns app objects with `id` instead of `_id` (see fromDoc).

// ---------------------------------------------------------------------------
// Statuses
// ---------------------------------------------------------------------------

// "pending" = signed up through a double opt-in form but hasn't confirmed yet (never emailed campaigns).
export const CONTACT_STATUSES = ["subscribed", "pending", "unsubscribed", "bounced", "complained"] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];

export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "paused", "sent", "cancelled"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_FORMATS = ["html", "text"] as const;
export type CampaignFormat = (typeof CAMPAIGN_FORMATS)[number];

/** How a campaign is delivered over time - see src/lib/sending/delivery.ts. Missing = "standard". */
export const CAMPAIGN_DELIVERIES = ["standard", "timezone", "smart"] as const;
export type CampaignDelivery = (typeof CAMPAIGN_DELIVERIES)[number];

export const SEND_STATUSES = ["queued", "sending", "sent", "failed", "skipped"] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];

// ---------------------------------------------------------------------------
// Documents (collection name in brackets)
// ---------------------------------------------------------------------------

/** [contacts] - `email` is unique, lower-cased and trimmed. */
export interface ContactDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  /** Free-form custom fields, e.g. { company: "Acme", city: "Leeds" }. */
  fields: Record<string, string>;
  status: ContactStatus;
  /** manual | import | api */
  source: string | null;
  /** Lists this contact belongs to (replaces a join table). */
  listIds: string[];
  unsubscribedAt: Date | null;
  // --- Optional fields: older documents may not have them (treat missing as empty/null) ---
  /** Free-form labels, lower-cased, e.g. ["vip", "webinar-2026"]. */
  tags?: string[];
  /** Where and when this person agreed to receive email. */
  consent?: ContactConsent | null;
  /** Engagement timestamps, maintained by the sender / tracking routes. */
  lastEmailedAt?: Date | null;
  lastOpenedAt?: Date | null;
  lastClickedAt?: Date | null;
  /** Set when a hard bounce / spam complaint changed the status. */
  bouncedAt?: Date | null;
  bounceReason?: string | null;
  /** Country code seen on their latest open/click (for "send in each person's time zone"). */
  country?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContactConsent {
  /** e.g. "form:<formId>", "import", "manual", "api" */
  source: string;
  ip?: string | null;
  at: Date;
  /** Double opt-in: when the confirmation link was clicked. */
  confirmedAt?: Date | null;
}

/** [lists] */
export interface ListDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** [media_folders] A folder in the Media library. Images (uploads.files) point at it with metadata.folderId. */
export interface MediaFolderDoc {
  _id: string;
  businessId?: string;
  name: string;
  /** Lower-cased name: unique among the folder's siblings (see the index in src/db/index.ts). */
  nameKey: string;
  /** Containing folder; null = top level of the library. */
  parentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** [templates] */
export interface TemplateDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  /** Default subject suggested when a campaign is created from this template. */
  subject: string | null;
  previewText: string | null;
  html: string;
  /** Visual-editor design (JSON string). null/missing = the HTML was written by hand. */
  design?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * [test_sends] One template test email to one address (the template test
 * centre). Never a campaign send: no contact, no stats.
 */
export interface TestSendDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  templateId: string;
  /** contentHash({ subject, html }) of what was sent, to spot later edits. */
  contentHash: string;
  to: string;
  subject: string;
  /** "Name <address>" of the sender used. */
  sender: string;
  status: "sent" | "failed";
  error: string | null;
  providerMessageId: string | null;
  createdAt: Date;
}

/** A/B subject test: part of the audience gets subject A or B; the rest gets the winner. */
export interface AbTest {
  subjectB: string;
  /** Percent of the audience in the test (split evenly between A and B), 10-100. */
  testPercent: number;
  /** Hours to wait before picking the winner by unique open rate. */
  waitHours: number;
  winner: "A" | "B" | null;
  decidedAt: Date | null;
}

// --- Campaign types (A/B test, auto resend, RSS) - logic in src/lib/campaign-types ---

/** Missing = "regular". */
export const CAMPAIGN_TYPES = ["regular", "ab", "resend", "rss"] as const;
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

/** Variant keys of a (multivariate) A/B test, at most 8. "A" is the campaign's own content. */
export const VARIANT_KEYS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type VariantKey = (typeof VARIANT_KEYS)[number];

/** One version of an A/B test email. null fields fall back to the campaign's own value. */
export interface VariantContent {
  key: VariantKey;
  subject: string | null;
  /** Design picker value ("template:<id>" / "starter:<key>"); its html is copied on save. */
  source: string | null;
  templateId: string | null;
  html: string | null;
  previewText: string | null;
  design: string | null;
  fromName: string | null;
}

export interface VariantResult {
  key: VariantKey;
  sent: number;
  /** Unique opens / clicks. */
  opened: number;
  clicked: number;
}

/** Stored once when the winner is picked; later opens/clicks never change it. */
export interface VariantDecision {
  at: Date;
  metric: "click" | "open";
  results: VariantResult[];
  by: "auto" | "manual";
}

/** Multivariate A/B test (campaign.type "ab"). */
export interface VariantTest {
  /** What differs between the variants. */
  variable: "subject" | "content" | "sender" | "subject_content";
  variants: VariantContent[];
  /** "sample": test on samplePercent%, then the winner goes to the rest. "split": everyone gets a variant. */
  mode: "sample" | "split";
  /** Percent of the audience in the test (all variants together), 5-90. */
  samplePercent: number;
  metric: "click" | "open";
  waitHours: number;
  /** testing -> decided, or testing -> manual (tie / no engagement) -> decided. */
  state: "testing" | "manual" | "decided";
  /** When the worker evaluates the test (set when sending starts). */
  decideAt: Date | null;
  winner: VariantKey | null;
  decidedAt: Date | null;
  decision: VariantDecision | null;
  /** Set once the held-back rest of the audience was released to the winner. */
  remainderReleasedAt: Date | null;
}

/** Auto resend (campaign.type "resend"): a second email to people who didn't open / click the first. */
export interface ResendSettings {
  condition: "not_opened" | "not_clicked";
  delayHours: number;
  /** Optional new subject (null = same subject). */
  subject: string | null;
  /** Optional different design (null = same email). Its html is copied on save. */
  source: string | null;
  templateId: string | null;
  html: string | null;
  previewText: string | null;
  design: string | null;
  state: "waiting" | "running" | "done" | "skipped";
  /** startedAt + delay (set when the first email starts sending). */
  dueAt: Date | null;
  claimedAt: Date | null;
  /** The child campaign holding the resend emails. */
  childId: string | null;
  resentAt: Date | null;
  resendCount: number;
  note: string | null;
}

/** RSS series (campaign.type "rss"): emails new feed posts on a schedule; each run is a child campaign. */
export interface RssSettings {
  feedUrl: string;
  /** Max posts per email. */
  itemCount: number;
  frequency: "daily" | "weekly";
  /** 0 = Sunday ... 6 = Saturday (weekly only). */
  weekday: number;
  /** "HH:mm" in timeZone. */
  time: string;
  timeZone: string;
  nextRunAt: Date | null;
  /** Claim while a run is in progress. */
  runningAt: Date | null;
  lastCheckedAt: Date | null;
  lastRunAt: Date | null;
  lastError: string | null;
  /** Ids (guid / link) of posts already emailed, newest first (capped). */
  seenIds: string[];
  /** Newest post date already emailed. */
  lastItemAt: Date | null;
  runCount: number;
}

/** [campaigns] */
export interface CampaignDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  subject: string;
  previewText: string | null;
  fromName: string;
  fromEmail: string;
  replyTo: string | null;
  /** Campaign's own copy of the HTML (copied from a template, then editable). */
  html: string;
  templateId: string | null;
  /** Target lists (replaces a join table). */
  listIds: string[];
  /** Target segments: audience = contacts in any list OR matching any segment. Missing = []. */
  segmentIds?: string[];
  /** Visual-editor design (JSON string) the html was generated from, if any. */
  design?: string | null;
  abTest?: AbTest | null;
  /** Missing = "regular". Chosen when the campaign is created, then locked. */
  type?: CampaignType;
  variantTest?: VariantTest | null;
  resend?: ResendSettings | null;
  rss?: RssSettings | null;
  /** Child campaigns (an RSS run, an auto resend) point at their parent. Hidden from the campaign list. */
  parentId?: string | null;
  runKind?: "rss" | "resend" | null;
  /** Why the system paused this campaign (e.g. high bounce rate). Cleared on resume. */
  pauseReason?: string | null;
  /** Set when a human resumed after an automatic bounce pause, so it is not paused again straight away. */
  bouncePauseIgnored?: boolean;
  /**
   * "html" (default when missing): HTML plus an automatic plain-text part.
   * "text": plain text only - no HTML part, no open pixel, so reports show opens as N/A.
   */
  format?: CampaignFormat;
  /** Hand-written plain-text version (merge tags allowed). null/missing = generated from the HTML. */
  textBody?: string | null;
  /** contentFingerprint() of the HTML when textBody was last edited - tells us the text is out of date. */
  textBodyFor?: string | null;
  /** Hidden from the normal campaign tabs; shown under "Archived". History is kept. */
  archivedAt?: Date | null;
  /** Free-text folder name for organising campaigns (null/missing = no folder). */
  folder?: string | null;
  status: CampaignStatus;
  /** UTC instant the worker sends at (derived from scheduledLocal + scheduledTimeZone). */
  scheduledAt: Date | null;
  /** Wall-clock send time as picked, "YYYY-MM-DDTHH:mm". */
  scheduledLocal?: string | null;
  /** IANA timezone of scheduledLocal, e.g. "Europe/London". */
  scheduledTimeZone?: string | null;
  /**
   * "standard" (missing): everyone at once. "timezone": scheduledLocal in each
   * person's own time zone (scheduledAt is then the earliest start anywhere).
   * "smart": over 24 hours, each person at their usual open hour.
   */
  delivery?: CampaignDelivery;
  startedAt: Date | null;
  completedAt: Date | null;
  /** Number of sends created when the campaign was queued. */
  totalRecipients: number;
  /** Internal: set while queueCampaign builds the send queue (crash-safe claim). */
  queueLockedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * [sends] One per (campaign, contact) - unique on that pair. The queue item and its tracking stats.
 * Automation emails are sends too: kind "automation", automationId set, and
 * campaignId = automationSendKey(automationId, stepId), so tracking, unsubscribe and stats work unchanged.
 */
export interface SendDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  campaignId: string;
  kind?: "campaign" | "automation";
  automationId?: string | null;
  /** A/B test variant; null/missing = not in the test group (receives the winner). */
  variant?: VariantKey | null;
  bouncedAt?: Date | null;
  complainedAt?: Date | null;
  contactId: string;
  /** Snapshot of the address at queue time. */
  email: string;
  status: SendStatus;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  messageId: string | null;
  sentAt: Date | null;
  openedAt: Date | null;
  clickedAt: Date | null;
  unsubscribedAt: Date | null;
  /** Every recorded open / click, including suspected bots (raw). */
  openCount: number;
  clickCount: number;
  /** How many of openCount / clickCount were suspected bots or Apple privacy-proxy opens. Missing = 0 (older data). */
  botOpenCount?: number;
  botClickCount?: number;
  /** A temporary delivery problem reported by the provider (mailbox full...). */
  softBouncedAt?: Date | null;
  /** Latest open/click. Missing on older data. */
  lastActivityAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** [clicks] One per tracked link click (suspected bots included, flagged). */
export interface ClickDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  sendId: string;
  campaignId: string;
  url: string;
  // Optional: older clicks don't have these (they were all counted as people).
  userAgent?: string | null;
  /** ISO country code from the hosting proxy's header, if it sent one. */
  country?: string | null;
  suspectedBot?: boolean;
  createdAt: Date;
}

/** [opens] One per open-pixel hit (suspected bots included, flagged). Older campaigns have none. */
export interface OpenDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  sendId: string;
  campaignId: string;
  userAgent: string | null;
  country: string | null;
  suspectedBot: boolean;
  /** Apple Mail Privacy Protection loaded the images. */
  privacyProxy: boolean;
  createdAt: Date;
}

/** [users] Admin accounts (email unique). */
export interface UserDoc {
  _id: string;
  email: string;
  /** scrypt hash - see lib/password.ts */
  passwordHash: string;
  name?: string | null;
  /** Bumped to sign out every session of this user (password change, "sign out everywhere"). */
  sessionVersion?: number;
  /** "admin" | "editor" | "viewer" (lib/permissions.ts). Missing on older accounts = admin. */
  role?: Role | null;
  /** Businesses an editor/viewer may open (admins can open all). Missing = none. */
  businessIds?: string[];
  resetTokenHash?: string | null;
  resetTokenExpiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// --- Businesses ---------------------------------------------------------------

/** SMTP login of a business's email provider. Empty host = dev mode (emails go to data/outbox). */
export interface BusinessSmtp {
  host: string;
  port: number;
  /** true = TLS from the start (port 465); false = STARTTLS (port 587). */
  secure: boolean;
  user: string;
  pass: string;
}

/**
 * [businesses] One business = one separate workspace: its own contacts, lists,
 * templates, campaigns and reports (they carry its `businessId`), plus the
 * sender, email server and limits below. Edited on Settings > Businesses.
 */
export interface BusinessDoc {
  _id: string;
  name: string;
  website: string | null;
  /** Logo image id in the uploads bucket, or null. */
  logoFileId: string | null;
  fromName: string;
  fromEmail: string;
  replyTo: string;
  /** Postal address shown in email footers (required by anti-spam laws). */
  companyAddress: string;
  /** Add an unsubscribe footer to emails whose design has no {{unsubscribe_url}} link. */
  unsubscribeFooter: boolean;
  /** IANA time zone used as the default when scheduling, e.g. "Europe/London". */
  timeZone: string;
  /** Max emails per second through this business's email server. */
  sendRatePerSecond: number;
  /** Max emails per calendar day (UTC) for this business. 0 = no limit. */
  dailySendLimit: number;
  /** Auto-pause a sending campaign when its bounce rate (%) goes above this. 0 = off. */
  bouncePauseRate: number;
  smtp: BusinessSmtp;
  createdAt: Date;
  updatedAt: Date;
}

export type Business = WithId<BusinessDoc>;

// --- Activity log -----------------------------------------------------------

/** One entry in the activity log (Settings > Activity log). Never holds secrets. */
export interface AuditLogDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string | null;
  /** The user's id, or null for system actions (worker, scripts). */
  actorId: string | null;
  actorEmail: string | null;
  /** e.g. "campaign.send", "settings.sender", "team.role". */
  action: string;
  /** e.g. "campaign", "contact", "settings", "user". */
  objectType: string;
  objectId: string | null;
  details: Record<string, unknown> | null;
  createdAt: Date;
}

// --- Segments ---------------------------------------------------------------

export type SegmentRule =
  | { type: "list"; op: "in" | "not_in"; listId: string }
  | { type: "tag"; op: "has" | "not_has"; tag: string }
  | {
      type: "field";
      /** "email" | "first_name" | "last_name" | a custom field key */
      field: string;
      op: "equals" | "not_equals" | "contains" | "starts_with" | "exists" | "not_exists";
      value?: string;
    }
  | { type: "created"; op: "in_last_days" | "before" | "after"; /** days, or an ISO date */ value: string }
  | {
      type: "activity";
      activity: "opened" | "clicked" | "not_opened" | "not_clicked";
      /** any email in the last N days, or one specific campaign */
      scope: "last_days" | "campaign";
      days?: number;
      campaignId?: string;
    };

/** [segments] A saved filter over contacts, evaluated live. */
export interface SegmentDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  description: string | null;
  /** "all" = every rule must match (AND); "any" = at least one (OR). */
  match: "all" | "any";
  rules: SegmentRule[];
  createdAt: Date;
  updatedAt: Date;
}

// --- Sign-up forms ------------------------------------------------------------

export interface FormField {
  /** "first_name" | "last_name" | a custom field key */
  key: string;
  label: string;
  required: boolean;
}

/** [forms] Public sign-up form (hosted page /f/<id> + embeddable POST endpoint). */
export interface FormDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  /** Lists new subscribers are added to. */
  listIds: string[];
  tags: string[];
  /** Extra fields besides email. */
  fields: FormField[];
  /** Send a confirmation email; the contact stays "pending" until the link is clicked. */
  doubleOptIn: boolean;
  title: string;
  description: string | null;
  buttonText: string;
  successMessage: string;
  redirectUrl: string | null;
  active: boolean;
  submissions: number;
  createdAt: Date;
  updatedAt: Date;
}

// --- Automations ----------------------------------------------------------------

export type AutomationTrigger =
  | { type: "list_joined"; listId: string }
  | { type: "form_submitted"; formId: string }
  | { type: "tag_added"; tag: string };

export interface AutomationStep {
  id: string;
  /** Wait this long after the trigger (step 1) or after the previous step. */
  delayMinutes: number;
  subject: string;
  previewText: string | null;
  html: string;
  design?: string | null;
}

/** [automations] An email series sent automatically after a trigger (welcome email, drip). */
export interface AutomationDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  status: "draft" | "active" | "paused";
  trigger: AutomationTrigger;
  steps: AutomationStep[];
  fromName: string;
  fromEmail: string;
  replyTo: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** [enrollments] One contact's progress through an automation (unique on the pair). */
export interface EnrollmentDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  automationId: string;
  contactId: string;
  /** Index of the next step to send. */
  stepIndex: number;
  nextRunAt: Date;
  status: "active" | "completed" | "stopped";
  createdAt: Date;
  updatedAt: Date;
}

/** The synthetic campaignId used on sends of one automation step. */
export function automationSendKey(automationId: string, stepId: string): string {
  return "auto:" + automationId + ":" + stepId;
}

// --- API keys & rate limiting ------------------------------------------------------

/** [apiKeys] Keys for the public REST API. Only a hash is stored. */
export interface ApiKeyDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  /** sha256 hex of the full key */
  keyHash: string;
  /** First characters, shown in the UI to tell keys apart. */
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** [rateLimits] Fixed-window counters (TTL index on expiresAt). _id is the bucket key. */
export interface RateLimitDoc {
  _id: string;
  count: number;
  expiresAt: Date;
}

/** [reports] A saved /reports view: its name and URL query string, private to its owner. */
export interface ReportDoc {
  _id: string;
  /** The business this belongs to (src/lib/business-context.ts). Set by collections() on insert. */
  businessId?: string;
  name: string;
  /** Report settings as a query string (range, from, to, group, list, m1, m2, compare). */
  query: string;
  /** users._id of the person who saved it. */
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// App-facing types: same fields, `id` instead of `_id`
// ---------------------------------------------------------------------------

export type WithId<T extends { _id: string }> = Omit<T, "_id"> & { id: string };

export type Contact = WithId<ContactDoc>;
export type List = WithId<ListDoc>;
export type Template = WithId<TemplateDoc>;
export type Campaign = WithId<CampaignDoc>;
export type EmailSend = WithId<SendDoc>;
export type Click = WithId<ClickDoc>;
export type Segment = WithId<SegmentDoc>;
export type Form = WithId<FormDoc>;
export type Automation = WithId<AutomationDoc>;

/** Convert a Mongo document to an app object (`_id` -> `id`). */
export function fromDoc<T extends { _id: string }>(doc: T): WithId<T> {
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
}

export function newId(): string {
  return crypto.randomUUID();
}
