import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asOwner, asWorker, callTool, createTestUser } from "./helpers";

const NOT_SET = { currency: null, fiscalYearStartMonth: null, salesThreshold: null };
const get = async (token: string) => (await callTool(token, "get_company_settings")).structuredContent;
const update = (token: string, changes: Record<string, unknown>) => callTool(token, "update_company_settings", changes);
const cacheKeys = async () => (await env.TENANT_CACHE.list()).keys.map((k) => k.name);

afterEach(() => vi.restoreAllMocks());

describe("company settings", () => {
  it("are null until an admin sets them, and an update changes only what it was given", async () => {
    const { token } = await createTestUser("admin");
    expect(await get(token)).toEqual(NOT_SET);
    expect((await update(token, { currency: "pkr", salesThreshold: 5000.5 })).structuredContent).toEqual({ ...NOT_SET, currency: "PKR", salesThreshold: 5000.5 });
    expect((await update(token, { fiscalYearStartMonth: 7 })).structuredContent).toEqual({ currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 5000.5 });
  });

  it("show the new value on the very next read, because the update clears the cache", async () => {
    const { token } = await createTestUser("admin");
    await update(token, { currency: "PKR" });
    expect((await get(token)).currency).toBe("PKR"); // now in the cache
    await update(token, { currency: "USD" });
    expect((await get(token)).currency).toBe("USD");
  });

  it("really come from the cache on a second read, under the company's own key", async () => {
    const { orgId, token } = await createTestUser("admin");
    await update(token, { currency: "PKR" });
    await get(token);
    expect(await cacheKeys()).toContain(`org:${orgId}:settings`);
    // Changed behind the server's back, so only the cached copy still says PKR.
    await asOwner((c) => c.query("UPDATE sales.company_settings SET currency = 'EUR' WHERE org_id = $1", [orgId]));
    expect((await get(token)).currency).toBe("PKR");
  });

  it("never mix two companies, in Neon or in the cache", async () => {
    const [a, b] = [await createTestUser("admin"), await createTestUser("admin")];
    await update(a.token, { currency: "PKR" });
    expect((await get(a.token)).currency).toBe("PKR");
    expect(await get(b.token)).toEqual(NOT_SET);
    await update(b.token, { currency: "USD" });
    expect([(await get(a.token)).currency, (await get(b.token)).currency]).toEqual(["PKR", "USD"]);
    expect((await cacheKeys()).every((key) => key.startsWith("org:"))).toBe(true);
  });

  it("can be read by a member but not changed", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    await update(admin.token, { currency: "PKR" });
    const refused = await update(member.token, { currency: "USD" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("Forbidden (403)");
    expect((await get(member.token)).currency).toBe("PKR");
  });

  it.each([
    ["nothing to change", {}, "at least one setting"],
    ["an unknown currency", { currency: "XQZ" }, "currency code"],
    ["month 13", { fiscalYearStartMonth: 13 }, "month from 1"],
    ["a threshold of zero", { salesThreshold: 0 }, "above zero"],
  ])("refuse %s", async (_, changes, message) => {
    const { token } = await createTestUser("admin");
    const result = await update(token, changes);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(message);
  });

  it("still work when KV is down", async () => {
    const { token } = await createTestUser("admin");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const method of ["get", "put", "delete"] as const) vi.spyOn(env.TENANT_CACHE, method).mockRejectedValue(new Error("KV is down"));
    expect((await update(token, { currency: "PKR" })).isError).toBeFalsy();
    expect((await get(token)).currency).toBe("PKR");
    expect(log).toHaveBeenCalled();
  });

  it("are hidden and protected by the database itself", async () => {
    const [a, b] = [await createTestUser("admin"), await createTestUser("admin")];
    await update(a.token, { currency: "PKR" });
    await asWorker(async (c) => {
      expect((await c.query("SELECT * FROM sales.company_settings")).rows).toEqual([]); // no company set
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
      expect((await c.query("SELECT * FROM sales.company_settings")).rows).toEqual([]);
      expect((await c.query("UPDATE sales.company_settings SET currency = 'EUR' WHERE org_id = $1", [a.orgId])).rowCount).toBe(0);
      await expect(c.query("INSERT INTO sales.company_settings (org_id, currency) VALUES ('org_not_b', 'EUR')")).rejects.toThrow(/row-level security/);
      await c.query("ROLLBACK");
    });
  });
});
