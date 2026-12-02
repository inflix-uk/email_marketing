import { EmailPreview } from "@/components/email-editor";
import { Card, CardBody, CardHeader } from "@/components/ui/layout";
import type { Campaign } from "@/db/schema";
import { personalisationExample } from "@/lib/personalisation";
import { htmlToPlainText } from "@/lib/plain-text";
import { formatUkDateTime } from "@/lib/reports/time-buckets";
import { displaySubject } from "../_lib/display";
import { isTextOnly } from "./report-state";

/** "View email" tab: the email exactly as it was sent - envelope details and the content. */
export function ReportEmail({ campaign, lists }: { campaign: Campaign; lists: { id: string; name: string }[] }) {
  const textOnly = isTextOnly(campaign);
  const subject = displaySubject(campaign.subject);
  const preview = campaign.previewText?.trim() ?? "";
  const rows: [string, string][] = [
    ["Subject", personalisationExample(subject)?.filled ?? subject],
    ...(!textOnly && preview ? ([["Preview text", personalisationExample(preview)?.filled ?? preview]] as [string, string][]) : []),
    ["From", campaign.fromName ? `${campaign.fromName} <${campaign.fromEmail}>` : campaign.fromEmail],
    ...(campaign.replyTo ? ([["Reply-to", campaign.replyTo]] as [string, string][]) : []),
    ["Sent to", lists.length ? lists.map((l) => l.name).join(", ") : "—"],
    ["Sent", formatUkDateTime(campaign.startedAt)],
    ["Format", textOnly ? "Plain text" : "HTML"],
  ];

  return (
    <div className="grid items-start gap-6 xl:grid-cols-5">
      <Card className="overflow-hidden xl:col-span-3">
        <CardHeader title="Email" description="Merge tags show example values." />
        {textOnly ? (
          <pre className="max-h-[760px] overflow-auto whitespace-pre-wrap p-4 font-mono text-xs text-slate-800">
            {campaign.textBody?.trim() || htmlToPlainText(campaign.html)}
          </pre>
        ) : (
          <EmailPreview html={campaign.html} height={760} />
        )}
      </Card>
      <Card className="xl:col-span-2">
        <CardHeader title="Details" />
        <CardBody>
          <dl className="space-y-3 text-sm">
            {rows.map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs font-medium text-slate-500">{label}</dt>
                <dd className="break-words text-slate-900">{value}</dd>
              </div>
            ))}
          </dl>
        </CardBody>
      </Card>
    </div>
  );
}
