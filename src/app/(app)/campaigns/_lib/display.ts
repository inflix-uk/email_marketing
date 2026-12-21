import type { CampaignStatus } from "@/db/schema";
import { formatUkDateTime } from "@/lib/reports/time-buckets";

/** "Hi {{first_name | there}}" -> "Hi [first name]": readable subjects in titles and lists. */
export function displaySubject(subject: string): string {
  return subject.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*(?:\|[^}]*)?\}\}/g, (_m, key: string) => `[${key.replace(/_/g, " ").toLowerCase()}]`);
}

/**
 * "Sent 17 Dec 2026, 13:31:48" (UK time) for a campaign that has gone out;
 * "" for drafts and scheduled ones. Used on the report header and the campaigns list.
 */
export function campaignStatusLine(campaign: {
  status: CampaignStatus;
  startedAt?: Date | null;
  completedAt?: Date | null;
  updatedAt: Date;
}): string {
  switch (campaign.status) {
    case "sending":
    case "paused":
      return `Started ${formatUkDateTime(campaign.startedAt)}`;
    case "sent":
      return `Sent ${formatUkDateTime(campaign.completedAt ?? campaign.startedAt)}`;
    case "cancelled":
      return `Stopped ${formatUkDateTime(campaign.completedAt ?? campaign.updatedAt)}`;
    default:
      return "";
  }
}
