import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { ButtonLink, SubmitButton } from "@/components/ui/button";
import { Alert } from "@/components/ui/form";
import { Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui/layout";
import { globalCollections } from "@/db";
import type { Business } from "@/db/schema";
import { getCurrentBusiness, listTeam, requireSession } from "@/lib/auth";
import { imagePath } from "@/lib/files/uploads";
import { listTimeZones } from "@/lib/schedule";
import { can, ROLE_LABELS } from "@/lib/permissions";
import { countSentToday } from "@/lib/sending";
import { getSettings, isDevMailer } from "@/lib/settings";
import { formatNumber } from "@/lib/utils";
import { switchBusinessAction } from "./businesses/actions";
import { BusinessDetailsForm } from "./businesses/business-forms";
import { AccountForm, EmailSendingForm, SenderForm, SendingLimitsForm } from "./forms";

export const metadata: Metadata = { title: "Settings" };

const LOCAL_URL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

/** The address this page was opened on, e.g. https://mail.example.com ("" if unknown). */
async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0].trim();
  if (!host) return "";
  const proto = (h.get("x-forwarded-proto") ?? "").split(",")[0].trim() || (LOCAL_URL.test(host) ? "http" : "https");
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return "";
  }
}

function Dot({ className }: { className: string }) {
  return <span aria-hidden className={`mr-1.5 inline-block h-2 w-2 rounded-full align-middle ${className}`} />;
}

function BusinessLogo({ business, size = "h-9 w-9" }: { business: Business; size?: string }) {
  return (
    <span className={`flex ${size} shrink-0 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-500`}>
      {business.logoFileId ? (
        // eslint-disable-next-line @next/next/no-img-element -- own image route
        <img src={imagePath(business.logoFileId)} alt="" className="h-full w-full object-contain" />
      ) : (
        business.name.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

const NOTICES: Record<string, string> = {
  "business-created": "Business added. You're now working in it - everything below is for this business.",
};

type Props = { searchParams: Promise<{ notice?: string; logo?: string }> };

export default async function SettingsPage({ searchParams }: Props) {
  const session = await requireSession();
  const query = await searchParams;
  const { settings: settingsCollection } = await globalCollections();
  const [settings, stored, team, origin, sentToday, current] = await Promise.all([
    getSettings(),
    settingsCollection.findOne({ _id: "app" }, { projection: { appUrl: 1 } }),
    listTeam(),
    requestOrigin(),
    countSentToday(),
    getCurrentBusiness(),
  ]);
  const business = current?.business ?? null;
  const notice = query.notice ? NOTICES[query.notice] : undefined;
  const { smtp } = settings;
  const notSetUp = isDevMailer(settings);

  // Website address: suggest this page's address when none is stored yet (or the
  // stored one is a localhost address while the app is opened on a real domain).
  const storedUrl = stored?.appUrl?.trim() ?? "";
  const suggest = Boolean(origin) && (!storedUrl || (LOCAL_URL.test(storedUrl) && !LOCAL_URL.test(origin)));
  const appUrl = suggest ? origin : storedUrl || settings.appUrl;

  // Editors and viewers only see their own account and the team.
  const canEditSettings = can(session.role, "settings");

  return (
    <>
      <PageHeader
        title="Settings"
        description={business ? <>For <span className="font-medium text-slate-700">{business.name}</span></> : undefined}
        actions={
          can(session.role, "audit") ? (
            <Link href="/settings/activity" className="text-sm font-medium text-indigo-600 hover:text-indigo-500">
              Activity log
            </Link>
          ) : undefined
        }
      />

      {notice ? (
        <div className="mb-6">
          <Alert tone="success">
            {notice}
            {query.logo === "failed" ? " The logo couldn't be saved - add it again under Business details." : ""}
          </Alert>
        </div>
      ) : null}

      <div className="grid items-start gap-6 xl:grid-cols-2">
        {canEditSettings && business ? (
          <>
            <Card>
              <CardHeader title="Business details" />
              <CardBody>
                <BusinessDetailsForm
                  initial={{
                    name: business.name,
                    website: business.website,
                    timeZone: business.timeZone,
                    logoUrl: business.logoFileId ? imagePath(business.logoFileId) : null,
                  }}
                  zones={listTimeZones()}
                />
              </CardBody>
            </Card>

            <Card>
              <CardHeader
                title="Email sending"
                description={
                  notSetUp ? (
                    <>
                      <Dot className="bg-amber-500" />
                      Not set up yet - emails won&apos;t be sent until you add your email provider.
                    </>
                  ) : (
                    <>
                      <Dot className="bg-emerald-500" />
                      Sending through <span className="font-medium text-slate-700">{smtp.host}</span>
                    </>
                  )
                }
              />
              <CardBody>
                <EmailSendingForm
                  initial={{
                    host: smtp.host,
                    port: smtp.port,
                    secure: smtp.secure,
                    user: smtp.user,
                    // Only whether one is saved - the password itself stays on the server.
                    hasPassword: Boolean(smtp.host && smtp.pass),
                  }}
                  testTo={/@example\.(com|org|net)$/i.test(session.email) ? "" : session.email}
                />
              </CardBody>
            </Card>

            <Card>
              <CardHeader
                title="Sending limits"
                description={
                  settings.dailySendLimit > 0 ? (
                    <>
                      <Dot className={sentToday >= settings.dailySendLimit ? "bg-amber-500" : "bg-emerald-500"} />
                      {formatNumber(sentToday)} of {formatNumber(settings.dailySendLimit)} sent today
                      {sentToday >= settings.dailySendLimit ? " - the rest go out after midnight (UTC)" : ""}
                    </>
                  ) : (
                    `${formatNumber(sentToday)} sent today · no daily limit`
                  )
                }
              />
              <CardBody>
                <SendingLimitsForm
                  initial={{ dailySendLimit: settings.dailySendLimit, sendRatePerSecond: settings.sendRatePerSecond }}
                />
              </CardBody>
            </Card>

            <Card>
              <CardHeader title="Sender" />
              <CardBody>
                <SenderForm
                  initial={{
                    fromName: settings.fromName,
                    fromEmail: settings.fromEmail,
                    replyTo: settings.replyTo,
                    companyAddress: settings.companyAddress,
                    unsubscribeFooter: settings.unsubscribeFooter,
                    appUrl,
                  }}
                  appUrlSaved={!suggest}
                />
              </CardBody>
            </Card>
          </>
        ) : null}

        {current && (canEditSettings || current.businesses.length > 1) ? (
          <Card className="xl:col-span-2">
            <CardHeader
              title="Businesses"
              description="Each business has its own contacts, lists, templates, campaigns, reports and email sending."
              actions={
                canEditSettings ? (
                  <ButtonLink href="/settings/businesses/new" size="sm">
                    Add business
                  </ButtonLink>
                ) : undefined
              }
            />
            <CardBody className="p-0">
              <ul className="divide-y divide-slate-100">
                {current.businesses.map((b) => {
                  const isCurrent = b.id === current.business.id;
                  return (
                    <li key={b.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                      <BusinessLogo business={b} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-slate-900">{b.name}</p>
                        <p className="truncate text-xs text-slate-500">
                          {b.fromEmail || "No sender yet"}
                          {" · "}
                          {b.smtp.host ? `Sends through ${b.smtp.host}` : "Email sending not set up"}
                        </p>
                      </div>
                      {isCurrent ? (
                        <Badge tone="indigo">Current</Badge>
                      ) : (
                        <form action={switchBusinessAction} data-business-switch="">
                          <input type="hidden" name="businessId" value={b.id} />
                          <input type="hidden" name="next" value="/settings" />
                          <SubmitButton variant="secondary" size="sm" pendingText="Switching...">
                            Switch
                          </SubmitButton>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            </CardBody>
          </Card>
        ) : null}

        <Card>
          <CardHeader title="Account" description={`Your role: ${ROLE_LABELS[session.role]}`} />
          <CardBody>
            <AccountForm email={session.email} />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Team"
            actions={
              <Link href="/settings/team" className="text-sm font-medium text-indigo-600 hover:text-indigo-500">
                {can(session.role, "team") ? "Manage team" : "See team"}
              </Link>
            }
          />
          <CardBody>
            <ul className="space-y-1.5 text-sm text-slate-700">
              {team.slice(0, 5).map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2">
                  <span className="truncate">{m.email}</span>
                  <span className="text-xs text-slate-500">{ROLE_LABELS[m.role]}</span>
                  {m.email === session.email ? <Badge tone="indigo">You</Badge> : null}
                  {m.pending ? <Badge tone="yellow">Invited</Badge> : null}
                </li>
              ))}
              {team.length > 5 ? <li className="text-slate-500">and {team.length - 5} more</li> : null}
            </ul>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
