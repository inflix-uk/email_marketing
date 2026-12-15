import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { businessFromLegacySettings, FIRST_BUSINESS_ID, newBusinessDefaults, withBusiness } from "@/db";
import type { BusinessDoc } from "@/db/schema";
import {
  bindBusiness,
  currentBusinessId,
  explicitBusinessId,
  fillBusiness,
  NoBusinessError,
  runWithBusiness,
  runWithBusinessToBeSet,
} from "@/lib/business-context";
import { mergeSettings } from "@/lib/settings";
import { canOpenBusiness } from "./index";

describe("canOpenBusiness", () => {
  test("admins open every business", () => {
    assert.equal(canOpenBusiness({ role: "admin", businessIds: [] }, "b1"), true);
  });

  test("editors and viewers open only the ticked ones", () => {
    assert.equal(canOpenBusiness({ role: "editor", businessIds: ["b1"] }, "b1"), true);
    assert.equal(canOpenBusiness({ role: "editor", businessIds: ["b1"] }, "b2"), false);
    assert.equal(canOpenBusiness({ role: "viewer", businessIds: null }, "b1"), false);
  });
});

describe("withBusiness", () => {
  test("adds the business to a filter", () => {
    assert.deepEqual(withBusiness({ status: "sent" }, "b1"), { status: "sent", businessId: "b1" });
    assert.deepEqual(withBusiness(undefined, "b1"), { businessId: "b1" });
  });

  test("the scope always wins over a businessId in the filter", () => {
    assert.deepEqual(withBusiness({ businessId: "other" }, "b1"), { businessId: "b1" });
  });
});

describe("business context", () => {
  test("runWithBusiness is seen by everything it awaits", async () => {
    const seen = await runWithBusiness("b1", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return currentBusinessId();
    });
    assert.equal(seen, "b1");
    assert.equal(explicitBusinessId(), null);
  });

  test("nested runs don't leak into each other", async () => {
    const [a, b] = await Promise.all([
      runWithBusiness("a", () => currentBusinessId()),
      runWithBusiness("b", () => currentBusinessId()),
    ]);
    assert.deepEqual([a, b], ["a", "b"]);
  });

  test("bindBusiness runs later in the business it was bound to", async () => {
    const later = bindBusiness("b2", () => currentBusinessId());
    assert.equal(await later(), "b2");
  });

  test("an unfilled slot refuses instead of falling back", async () => {
    await runWithBusinessToBeSet(async () => {
      await assert.rejects(currentBusinessId(), NoBusinessError);
      fillBusiness("b3");
      assert.equal(await currentBusinessId(), "b3");
      assert.throws(() => fillBusiness("b4"), NoBusinessError);
    });
  });

  test("fillBusiness needs a slot", () => {
    assert.throws(() => fillBusiness("b1"), NoBusinessError);
  });
});

describe("businessFromLegacySettings", () => {
  test("keeps the sender, email server and limits of an older install", () => {
    const b = businessFromLegacySettings(
      {
        _id: "app",
        fromName: "Zextons",
        fromEmail: "hello@zextons.co.uk",
        companyAddress: "Zextons Limited",
        dailySendLimit: 500,
        smtp: { host: "smtp.zextons.co.uk", port: 465, secure: true },
      },
      new Date(0),
    );
    assert.equal(b._id, FIRST_BUSINESS_ID);
    assert.equal(b.name, "Zextons");
    assert.equal(b.fromEmail, "hello@zextons.co.uk");
    assert.equal(b.dailySendLimit, 500);
    assert.deepEqual(b.smtp, { host: "smtp.zextons.co.uk", port: 465, secure: true, user: "", pass: "" });
    assert.equal(b.sendRatePerSecond, newBusinessDefaults().sendRatePerSecond);
  });

  test("a nameless install gets a placeholder name", () => {
    assert.equal(businessFromLegacySettings(null, new Date(0)).name, "My business");
  });
});

describe("mergeSettings", () => {
  const business: BusinessDoc = {
    _id: "b1",
    name: "Zextons",
    ...newBusinessDefaults(),
    fromEmail: "hello@zextons.co.uk",
    timeZone: "Europe/Paris",
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };

  test("app URL is app-wide, the rest comes from the business", () => {
    const s = mergeSettings({ appUrl: "https://mail.zextons.co.uk" }, business);
    assert.equal(s.appUrl, "https://mail.zextons.co.uk");
    assert.equal(s.businessId, "b1");
    assert.equal(s.businessName, "Zextons");
    assert.equal(s.fromEmail, "hello@zextons.co.uk");
    assert.equal(s.timeZone, "Europe/Paris");
  });

  test("defaults when there is no business yet", () => {
    const s = mergeSettings(null, null);
    assert.equal(s.businessId, null);
    assert.equal(s.smtp.host, "");
  });
});
