import type { ServerContext } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db/client";
import type { TenantContext } from "../src/tenant/context";
import { databaseError } from "../src/tools/errors";
import { asOwner } from "./helpers";

const orgId = `org_for_tenant_${crypto.randomUUID().slice(0, 8)}`;
const tenant: TenantContext = { orgId, userId: "u1", role: "member", tier: "shared", requestId: "r1" };
/** What a tool gets for a signed-in user: only the part forTenant reads. */
const ctx = {
  http: { authInfo: { extra: { tenant } } },
} as unknown as ServerContext;

const addCustomer = (name: string) =>
  [`INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, $2, $2 || '@mart.example', 'Lahore')`, [orgId, name]] as const;
const saved = async () =>
  asOwner(async (c) => (await c.query<{ name: string }>("SELECT name FROM sales.customers WHERE org_id = $1", [orgId])).rows.map((r) => r.name));

describe("forTenant", () => {
  it("hands over the company from the token and sets it in the database", async () => {
    const seen = await forTenant(ctx, async (c, org) => ({
      org,
      setting: (await c.query("SELECT current_setting('app.tenant_id') AS v, current_setting('statement_timeout') AS t")).rows[0],
    }));
    expect(seen).toEqual({ org: orgId, setting: { v: orgId, t: "5s" } });
  });

  it("refuses to write unless the tool asked for it", async () => {
    await expect(forTenant(ctx, (c) => c.query(addCustomer("sneaky")[0], [...addCustomer("sneaky")[1]]))).rejects.toMatchObject({ code: "25006" });
    expect(await saved()).toEqual([]);
  });

  it("saves everything on success and nothing on failure", async () => {
    const [sql] = addCustomer("");
    await expect(
      forTenant(ctx, async (c) => {
        await c.query(sql, [orgId, "half"]);
        throw new Error("something broke later");
      }, { write: true }),
    ).rejects.toThrow("something broke later");
    expect(await saved()).toEqual([]);

    await forTenant(ctx, (c) => c.query(sql, [orgId, "whole"]), { write: true });
    expect(await saved()).toEqual(["whole"]);
  });

  it("refuses a request without a signed-in user", async () => {
    await expect(forTenant({} as ServerContext, async () => "never")).rejects.toThrow("no signed-in user");
  });
});

describe("database errors", () => {
  afterEach(() => vi.restoreAllMocks());

  it("don't quote the clashing row, because Postgres leaves it out under row-level security", async () => {
    const [sql] = addCustomer("");
    await forTenant(ctx, (c) => c.query(sql, [orgId, "duplicate"]), { write: true });
    const error = await forTenant(ctx, (c) => c.query(sql, [orgId, "duplicate"]), { write: true }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "23505" });
    expect((error as { detail?: string }).detail).toBeUndefined();
  });

  it("put only the company, request, tool and error code in the log, and neither data nor SQL in the answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Other errors do quote what was sent, such as this value that isn't a number.
    const error = await forTenant(ctx, (c) => c.query("SELECT $1::int", ["private@mart.example"])).catch((e: unknown) => e);
    expect((error as Error).message).toContain("private@mart.example");

    const result = databaseError(tenant, "some_tool", error, "Try again.");
    expect(log.mock.calls).toEqual([[{ orgId, requestId: "r1", tool: "some_tool", error: "22P02" }]]);
    expect(JSON.stringify(result)).not.toContain("private@mart.example");
  });
});
