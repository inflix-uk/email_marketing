// "Copy to list" on a campaign's Subscriber activity tab: put everyone in the
// current group (Opened, Clicked, Unopened...) on a list. Only list
// membership changes - a contact's status is never touched, so unsubscribed
// or bounced people stay that way and are still never emailed.

import { collections } from "@/db";
import { recipientsQuery, type ReportFilter, type ReportOptions } from "./campaign";

const CHUNK = 1000;

/** Adds the matching recipients' contacts to `listId`. Returns how many were newly added. */
export async function copyRecipientsToList(
  campaignId: string,
  filter: ReportFilter,
  search: string,
  o: ReportOptions,
  listId: string,
): Promise<number> {
  const { sends, contacts } = await collections();
  const query = await recipientsQuery(campaignId, filter, search, o);
  const cursor = sends.find(query, { projection: { contactId: 1 } }).sort({ campaignId: 1, contactId: 1 }).batchSize(CHUNK);
  let added = 0;
  let ids: string[] = [];
  const flush = async () => {
    if (ids.length === 0) return;
    const res = await contacts.updateMany(
      { _id: { $in: ids }, listIds: { $ne: listId } },
      { $addToSet: { listIds: listId }, $set: { updatedAt: new Date() } },
    );
    added += res.modifiedCount;
    ids = [];
  };
  try {
    for await (const send of cursor) {
      ids.push(send.contactId);
      if (ids.length >= CHUNK) await flush();
    }
    await flush();
  } finally {
    await cursor.close().catch(() => {});
  }
  return added;
}
