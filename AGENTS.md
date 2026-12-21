<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Project: Inflix Marketing (email campaign tool)

A standalone product. Never use anything related to Udemy / Ucademy (names, branding, domains, emails, sample data).

Stack: Next.js 16 App Router + React 19 + Tailwind v4, MongoDB (official `mongodb` driver, no ORM), nodemailer, zod v4, papaparse. Background sending runs in a separate worker process (`src/worker`).

## Configuration - nothing lives in .env
- First run: `/setup` asks for the MongoDB connection string (saved to `data/config.json`, git-ignored) and creates the admin account (`users` collection).
- App-wide settings (app URL, secrets) are one settings document. Sender, SMTP, company address, time zone and sending limits live on each **business** (`businesses` collection). `getSettings()` returns the current business's settings + the app URL; `updateSettings()` writes `appUrl` app-wide and the rest to the current business (`src/lib/settings.ts`, 5 s cache, shared by web + worker).
- Optional env overrides for servers only: `MONGODB_URI`, `AUTH_SECRET`.

## Commands
- `npm run dev` - web (port 3000) + worker. `npm run dev:web` / `npm run worker:dev` separately.
- `npm run mongo:local` - local MongoDB for development (mongodb://127.0.0.1:27017) if you don't use Atlas.
- `npm run typecheck`, `npm run lint`, `npm test` (node:test via tsx, files `src/**/*.test.ts`).
- `npm run db:seed` - demo data. `npx tsx scripts/dev-session.ts` - prints a `session=...` cookie for curl-testing logged-in pages.

## Layout
- `src/db/schema.ts` - document types (`ContactDoc`...), app types with `id` (`Contact`...), status constants, `fromDoc`, `newId`.
- `src/db/index.ts` - `collections()` (typed: contacts, lists, templates, campaigns, sends, clicks, users, settings), indexes, `isDuplicateKeyError`.
- `src/lib/` - shared helpers: `settings`, `config`, `render` (merge tags), `mailer`, `tokens` (signed public URLs; pure, take a `LinkContext` from `getLinkContext()`), `auth`/`session`/`password`, `utils`, `starter-templates`.
- `src/lib/sending/` - campaign queueing, message building, worker loop logic.
- `src/components/ui/` - UI kit (Button, ButtonLink, SubmitButton, Input, Textarea, Select, Field, Alert, PageHeader, Card, CardHeader, CardBody, Stat, EmptyState, Table/Th/Td/TBody, Badge, StatusBadge).
- `src/app/(app)/` - authenticated pages. Public: `/setup`, `/login`, `/u/[sendId]`, `/api/t/*`, `/api/unsubscribe/*`.

## Businesses (multi-tenant)
- Each business is a fully separate workspace: contacts, lists, templates, campaigns, sends, opens, clicks, segments, forms, automations, enrollments, API keys and saved reports carry `businessId`. The same email can be a contact in two businesses.
- `collections()` (src/db/index.ts) returns those collections **scoped to the current business** (filters, inserts, aggregations and bulk writes get `businessId` automatically; unknown methods throw). Use `globalCollections()` only for shared data (users, settings, businesses, rateLimits, audit_log) and cross-business lookups.
- The current business comes from `src/lib/business-context.ts`: signed-in requests resolve it from the `business` cookie (checked against access, `getCurrentBusiness()` in lib/auth.ts). Worker, public links (tracking, unsubscribe, forms, confirmation, webhooks) and the API must run inside `runWithBusiness(id, fn)` after looking up the owning send/form/contact/key (`businessOfSend` etc. in src/lib/businesses). `after()` callbacks need `bindBusiness`.
- Admins open every business; editors/viewers only `user.businessIds` (Settings > Team). Businesses are added on `/settings/businesses/new`; the Settings cards edit the current business; the sidebar has the switcher.
- The worker ticks once per business (own SMTP pool, pacer, daily quota and back-off). Pre-business installs are migrated on connect into business `FIRST_BUSINESS_ID` (flag `settings.businessesMigratedAt`).

## Data conventions (MongoDB)
- `_id` is a string UUID (`newId()`); convert to app objects with `fromDoc` (`_id` -> `id`). Never expose ObjectIds.
- Memberships are embedded arrays: `contact.listIds`, `campaign.listIds` (no join tables). Use `$addToSet` / `$pull`.
- Always set `createdAt` / `updatedAt` (Date) yourself on insert, `updatedAt` on update.
- No multi-document transactions (must work on a standalone mongod too): use atomic single-document updates (`findOneAndUpdate` / `updateOne` with a status condition) as claims, and unique indexes + `ordered: false` inserts for idempotency.
- Counts and stats in the database (`countDocuments`, aggregation pipelines), not by loading documents into JS. Batch writes with `bulkWrite` / `insertMany` in chunks (~1000).
- Escape user input used in `$regex` (search).

## Conventions
- Next 16: `params` / `searchParams` are Promises. Middleware is `src/proxy.ts` (cookie-presence check only). Type page props explicitly.
- Server Components by default; `"use client"` only for interactivity.
- Mutations are Server Actions in an `actions.ts` next to the page: `await requireSession()` first, validate with zod, then `revalidatePath(...)`. Return state objects for `useActionState` forms.
- Emails are stored lower-cased: `normalizeEmail` / `isValidEmail` from `@/lib/utils`.
- Never re-subscribe a contact whose status is `unsubscribed`/`bounced`/`complained` as a side effect (imports, list adds). Only an explicit manual edit may do that. The confirmed bulk "Subscribe" on /contacts counts as explicit, and only re-subscribes `unsubscribed`/`pending` (never bounced/complained).
- Code under `src/lib/**` and `src/db/**` also runs in the worker via tsx: don't import `server-only` or `next/*` there (except `lib/auth.ts`, `lib/setup.ts`). Scripts run as CommonJS: no top-level `await`.

## Keep the UI simple (owner's request)
- The app shows only: Campaigns (home), Contacts, Lists, Templates, Media, Reports, Settings. Few fields, few clicks, short plain labels, no jargon. The main area is full width.
- A campaign is one screen: Subject + Template + Lists, then Send now / Save draft / Schedule / Send test (`submitCampaign` in `campaigns/actions.ts` saves first, then runs the clicked intent). Content is copied from the chosen template on every save; emails are designed only in Templates. Sender comes from Settings (shown read-only). Preview text (preheader) sits under the subject; campaign name, reply-to (defaults to Settings), format (`campaign.format`: "html" | "text" = plain text only, no open pixel, opens N/A) and a hand-written plain-text version (`textBody`, stale warning via `textBodyFor` fingerprint, `src/lib/plain-text.ts`) are under a collapsed "More options". Every HTML email also gets an automatic text/plain part with "text (url)" links and the unsubscribe URL.
- Drafts autosave (`autosaveCampaign`, debounced in `compose-form.tsx`, drafts only; a new campaign gets its id/URL on the first autosave and later submits carry it as `campaignId`). "Use in campaign" on a template creates the draft straight away (`src/lib/campaigns/draft-store.ts`). "Edit design" / "New template" on a campaign open Templates with `?campaign=<id>`: the editor shows "Back to campaign", and saving the template copies its content into that campaign (`applyTemplateToCampaign`).
- Delivery over time (`campaign.delivery`, `src/lib/sending/delivery.ts`): Send now offers "Send now" or "Smart sending" (over 24 h, each person at their usual open hour); "Send later" offers "At this time", "Based on time zones" (scheduledLocal in each contact's zone from a `timezone`/`country` field or `contact.country` seen on opens; `scheduledAt` = earliest start, UTC+14) or "Smart sending". Implemented only via each send's `nextAttemptAt` in `queueCampaign`; ignored for A/B tests.
- Send now / Schedule are blocked server-side by `sendBlockers()` (`src/lib/sending/blockers.ts`). Scheduling stores `scheduledLocal` + `scheduledTimeZone` (IANA, default Europe/London) and the derived UTC `scheduledAt` (`src/lib/schedule.ts`, DST-safe). Sent campaigns are read-only; Duplicate to reuse.
- Campaign report tabs (`campaigns/[id]/report-state.ts`): Overview, View email, Subscriber activity (group dropdown with counts + Actions: Copy to list / Export CSV / Export CSV for Excel - `recipients-toolbar.tsx`, `copyRecipientsToListAction`, `/api/campaigns/[id]/export?format=excel`), Link activity, Click map, Location data. URL keys stay `recipients`/`links`/`devices`.
- The campaigns list (`src/lib/campaigns/workspace.ts`): tabs Sent / Drafts / Outbox / Archived, search, sort and folder filter in the URL; row "More" (Duplicate, Archive/Restore, Move to folder) and bulk select. Archived (`archivedAt`) campaigns are hidden from the normal tabs; `folder` is a free-text name.
- Segments, sign-up forms, automations, A/B tests and API keys have no UI any more (their old pages are unlinked; the lib code below still exists). Don't add them back to the UI unless asked.
- Every dropdown is the searchable Select2-style `Select` (`src/components/ui/select.tsx`): same props/children as `<select>`, with a hidden native select underneath. If code sets a select's `.value`, dispatch a bubbling `change` event so the dropdown updates.

## Feature areas added after the MVP
- **Segments** (`src/lib/segments`, `/segments`): saved live filters. `audienceFilter({ listIds, segmentIds })` is the single definition of a campaign audience (lists OR segments); senders add `status: "subscribed"`.
- **Sign-up forms + double opt-in** (`src/lib/forms`, `/forms`, public `/f/[formId]`, `/c/[token]`, `POST /api/subscribe/[formId]`). Unconfirmed sign-ups are contacts with status `pending` and are never emailed.
- **Public API** (`src/lib/api`, `/api/v1/*`, keys on `/settings/api`): `Authorization: Bearer <key>`; only a sha256 of the key is stored.
- **Automations** (`src/lib/automations`, `/automations`): `triggerAutomations(event)` after single-contact changes (never for imports or bulk actions), `processDueAutomations()` called by the worker. Automation emails are `sends` with `kind: "automation"` and `campaignId = automationSendKey(...)`.
- **Deliverability** (`src/lib/sending`): `recordBounce` / `recordComplaint`, provider webhooks at `/api/webhooks/[provider]?token=...`, auto-pause on high bounce rate, `remainingDailyQuota()`, A/B subject tests (`campaign.abTest`, `send.variant`).
- **Media** (`/media`, `src/lib/media`, `src/lib/files/uploads.ts`): the business's image library in folders (any depth; `media_folders`, names unique per parent via `nameKey`). Images are the GridFS `uploads` with `metadata.folderId` (null = top level); business logos (`metadata.kind: "logo"`) stay out of it. Upload, rename, move and delete images and folders; deleting a folder deletes everything in it. "Copy link" gives the public `/api/files/<id>` URL on the app URL.
- **Visual editor** (`src/components/email-editor`, `src/lib/email-design`): a design is JSON; the server re-renders the HTML from it on save (`parseDesign` -> `renderDesign` + `serializeDesign`). Images live in GridFS bucket `uploads`, served by the public `/api/files/[id]`.
- **Accounts** (`src/lib/auth.ts`, `/settings/team`, `/forgot-password`, `/reset-password`): sessions carry `sessionVersion`; bumping it signs the user out everywhere. `rateLimit(key, { limit, windowSeconds })` in `src/lib/rate-limit.ts` protects login and public endpoints.
- **Roles + activity log** (`src/lib/permissions.ts`, `src/lib/audit.ts`, `/settings/team`, `/settings/activity`): users have `role` admin/editor/viewer (missing = admin). Every mutating server action starts with `await requirePermission("edit" | "send" | "delete" | "export" | "settings" | "team")` instead of `requireSession()`; route handlers use `authorizeRequest(permission)`. Client UI hides buttons with `<Can permission>` / `useCan` from `@/components/role-context`. Record sends, deletes, exports, settings and team changes with `audit(session, "thing.verb", { type, id, details })` (never secrets).
- **Suppression is final**: a contact with `source: "suppression"` is never re-subscribed by forms, confirmation links, imports or the API - only by a manual re-subscribe.

## More commands
- `npm run db:backup` / `npm run db:restore -- <folder> [--drop] --yes` - database backup to `data/backups/`.
- `npm run user:reset-password -- someone@example.com` - set a new random password from the terminal.
