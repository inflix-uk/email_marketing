import type { NextRequest } from "next/server";
import { apiError, apiJson, authenticate, handleApi } from "@/lib/api/http";
import { getCampaignCounts } from "@/lib/reports/cross-campaign";
import { addDays, isIsoDate, londonDate, ratesOf, sumCounts } from "@/lib/reports/rollup";

const MAX_DAYS = 366;

/**
 * GET /api/v1/reports?from=YYYY-MM-DD&to=YYYY-MM-DD[&list=<list id>]
 * Campaign results for campaigns that started sending in the range (UK dates):
 * per campaign and in total. Defaults to the last 30 days. Used by the
 * Zextons admin's Email reports page.
 */
export function GET(request: NextRequest) {
  return handleApi(async () => {
    const auth = await authenticate(request);
    if (!auth.ok) return auth.response;

    const sp = request.nextUrl.searchParams;
    const today = londonDate(new Date());
    const to = sp.get("to") ?? today;
    const from = sp.get("from") ?? addDays(to, -29);
    if (!isIsoDate(from) || !isIsoDate(to)) return apiError(422, "invalid_date", "Use dates like 2026-12-01 for from and to.");
    if (from > to) return apiError(422, "invalid_range", "from must be on or before to.");
    if (addDays(from, MAX_DAYS) < to) return apiError(422, "invalid_range", `Ask for at most ${MAX_DAYS} days at a time.`);
    const list = sp.get("list")?.trim().slice(0, 100) || null;

    const rows = await getCampaignCounts({ from, to }, list);
    const totals = sumCounts(rows);
    return apiJson({
      range: { from, to },
      totals: { ...totals, ...ratesOf(totals) },
      campaigns: rows.map((r) => ({
        id: r.id,
        name: r.name,
        sent_at: r.sentAt,
        sent: r.sent,
        tracked: r.tracked,
        opens: r.opens,
        clicks: r.clicks,
        unsubscribes: r.unsubscribes,
        bounces: r.bounces,
        complaints: r.complaints,
        ...ratesOf(r),
      })),
    });
  });
}
