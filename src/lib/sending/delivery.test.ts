import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { contactTimeZone, parseDelivery, smartSendTime, timezoneCampaignStart, timezoneSendTime } from "./delivery";

describe("parseDelivery", () => {
  it("defaults to standard", () => {
    assert.equal(parseDelivery(undefined), "standard");
    assert.equal(parseDelivery("nonsense"), "standard");
    assert.equal(parseDelivery("smart"), "smart");
    assert.equal(parseDelivery("timezone"), "timezone");
  });
});

describe("smartSendTime", () => {
  const start = new Date("2026-11-27T10:30:00Z");
  it("sends at the start without history", () => {
    assert.equal(smartSendTime(start, undefined, "c1").getTime(), start.getTime());
    assert.equal(smartSendTime(start, null, "c1").getTime(), start.getTime());
  });
  it("picks the usual hour later today", () => {
    const at = smartSendTime(start, 18, "c1");
    assert.equal(at.getUTCDate(), 27);
    assert.equal(at.getUTCHours(), 18);
  });
  it("rolls to tomorrow when the hour has passed, always within 24 hours", () => {
    const at = smartSendTime(start, 8, "c1");
    assert.equal(at.getUTCDate(), 28);
    assert.equal(at.getUTCHours(), 8);
    for (let h = 0; h < 24; h++) {
      const t = smartSendTime(start, h, `contact-${h}`).getTime() - start.getTime();
      assert.ok(t >= 0 && t < 24 * 3_600_000, `hour ${h}`);
    }
  });
  it("is stable per contact", () => {
    assert.equal(smartSendTime(start, 18, "abc").getTime(), smartSendTime(start, 18, "abc").getTime());
  });
});

describe("contactTimeZone", () => {
  it("prefers a timezone field, then a country, then the fallback", () => {
    assert.equal(contactTimeZone({ fields: { timezone: "Asia/Dubai" }, country: "GB" }, "Europe/London"), "Asia/Dubai");
    assert.equal(contactTimeZone({ fields: { country: "pk" } }, "Europe/London"), "Asia/Karachi");
    assert.equal(contactTimeZone({ country: "AU" }, "Europe/London"), "Australia/Sydney");
    assert.equal(contactTimeZone({ country: "ZZ" }, "Europe/London"), "Europe/London");
    assert.equal(contactTimeZone({ fields: { timezone: "Not/AZone" } }, "Europe/London"), "Europe/London");
  });
});

describe("time zone delivery", () => {
  it("starts where the time comes first", () => {
    const now = new Date("2026-11-20T00:00:00Z");
    // 09:00 at UTC+14 = 19:00 UTC the day before.
    assert.equal(timezoneCampaignStart("2026-11-28T09:00", now)?.toISOString(), "2026-11-27T19:00:00.000Z");
    // Already reached somewhere: start now.
    assert.equal(timezoneCampaignStart("2026-11-20T09:00", now)?.toISOString(), now.toISOString());
  });
  it("sends at the local time, or straight away if it has passed", () => {
    const start = new Date("2026-11-27T19:00:00Z");
    assert.equal(timezoneSendTime("2026-11-28T09:00", "Europe/London", start).toISOString(), "2026-11-28T09:00:00.000Z");
    assert.equal(timezoneSendTime("2026-11-28T09:00", "Asia/Dubai", start).toISOString(), "2026-11-28T05:00:00.000Z");
    const late = new Date("2026-11-28T06:00:00Z");
    assert.equal(timezoneSendTime("2026-11-28T09:00", "Asia/Dubai", late).toISOString(), late.toISOString());
  });
});
