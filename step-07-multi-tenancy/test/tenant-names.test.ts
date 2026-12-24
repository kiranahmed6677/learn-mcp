import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant/context";
import { tenantEnvelopeSchema, toEnvelope } from "../src/tenant/envelope";
import { tenantKey, tenantObjectName } from "../src/tenant/names";

const a: TenantContext = { orgId: "orgA", userId: "u1", role: "admin", tier: "shared", requestId: "r1" };
const b: TenantContext = { ...a, orgId: "orgB" };

describe("tenantKey", () => {
  it("starts with the company", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA:settings");
    expect(tenantKey(a, "cache", "orders")).toBe("org:orgA:cache:orders");
  });

  it("differs between companies", () => {
    expect(tenantKey(a, "settings")).not.toBe(tenantKey(b, "settings"));
  });

  it("can't be tricked into another key by a separator inside a part", () => {
    expect(tenantKey(a, "x:y")).not.toBe(tenantKey(a, "x", "y"));
    // A company id that tries to look like orgA's settings.
    expect(tenantKey({ orgId: "orgA:settings" }, "x")).not.toBe(tenantKey(a, "settings", "x"));
  });

  it("refuses an empty company or part", () => {
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow("empty part");
    expect(() => tenantKey(a, "")).toThrow("empty part");
  });
});

describe("tenantObjectName", () => {
  it("names one user in one company", () => {
    expect(tenantObjectName(a)).toBe("org:orgA:user:u1");
  });

  it("gives the same person another object in another company", () => {
    expect(tenantObjectName(a)).not.toBe(tenantObjectName(b));
  });

  it("refuses an empty user", () => {
    expect(() => tenantObjectName({ orgId: "orgA", userId: "" })).toThrow("empty part");
  });
});

describe("TenantEnvelope", () => {
  it("carries company, user and request, and no role or tier", () => {
    expect(toEnvelope(a)).toEqual({ orgId: "orgA", userId: "u1", requestId: "r1" });
  });

  it("survives a trip through a queue as JSON", () => {
    expect(tenantEnvelopeSchema.parse(JSON.parse(JSON.stringify(toEnvelope(a))))).toEqual(toEnvelope(a));
  });

  it.each([
    ["no company", { userId: "u1", requestId: "r1" }],
    ["an empty company", { orgId: "", userId: "u1", requestId: "r1" }],
    ["no user", { orgId: "orgA", requestId: "r1" }],
    ["no request", { orgId: "orgA", userId: "u1" }],
    ["a role somebody slipped in", { orgId: "orgA", userId: "u1", requestId: "r1", role: "admin" }],
  ])("refuses an envelope with %s", (_, envelope) => {
    expect(tenantEnvelopeSchema.safeParse(envelope).success).toBe(false);
  });
});
