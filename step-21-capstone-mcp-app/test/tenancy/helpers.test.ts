// Unit tests for the tenant-scoped names every later step builds on.
import { describe, expect, it } from "vitest";
import { tenantKey, tenantObjectName, toEnvelope, type TenantContext } from "../../src/platform/tenant";

const ctx: TenantContext = {
  orgId: "org_A",
  userId: "user_1",
  role: "member",
  tier: "shared",
  hyperdriveBinding: null,
  requestId: "req-1",
};

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org_A:settings");
    expect(tenantKey(ctx, "cache", "report", "2026")).toBe("org:org_A:cache:report:2026");
  });

  it("can't be tricked into another company's prefix by a part with a colon", () => {
    const key = tenantKey(ctx, "x:org:org_B:settings");
    expect(key.startsWith("org:org_A:")).toBe(true);
    expect(key.split(":")).toHaveLength(3);
  });

  it("refuses a key with no part, or an empty part", () => {
    expect(() => tenantKey(ctx)).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names per-person and company-wide objects", () => {
    expect(tenantObjectName(ctx)).toBe("org:org_A:user:user_1");
    expect(tenantObjectName(ctx, "company")).toBe("org:org_A");
  });

  it("gives the same person different objects in different companies", () => {
    expect(tenantObjectName({ ...ctx, orgId: "org_B" })).not.toBe(tenantObjectName(ctx));
  });
});

describe("TenantEnvelope", () => {
  it("carries exactly company, user and request, and nothing to trust later", () => {
    expect(toEnvelope(ctx)).toEqual({ orgId: "org_A", userId: "user_1", requestId: "req-1" });
  });
});
