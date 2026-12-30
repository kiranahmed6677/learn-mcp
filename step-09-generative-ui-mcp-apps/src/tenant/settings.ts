import type { ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { errorCode, forTenant } from "../db/client";
import { requireTenant, type TenantContext } from "./context";
import { tenantKey } from "./names";

// Each company's own settings. Neon holds the truth, under row-level security.
// Workers KV holds a copy, because settings are read often and change rarely.

export const settingsSchema = z.object({
  currency: z.string().nullable().describe("ISO 4217 code, such as PKR. Null when it isn't set."),
  fiscalYearStartMonth: z.number().int().nullable().describe("The month the company's fiscal year starts, 1 to 12. Null when it isn't set."),
  salesThreshold: z.number().nullable().describe("The monthly sales total worth an alert, in the company's currency. Null when it isn't set."),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

/**
 * How long a copy may live. Deleting it on every update is what keeps it fresh;
 * this limits the damage when that isn't enough: KV can take a minute to forget
 * a value in other regions, and a read that started before an update can save
 * the old value just after it.
 */
const CACHE_SECONDS = 300;

const COLUMNS = `currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold::float8 AS "salesThreshold"`;
const READ_SQL = `SELECT ${COLUMNS} FROM sales.company_settings WHERE org_id = $1`;
// COALESCE keeps every setting that wasn't given.
const UPDATE_SQL = `
  INSERT INTO sales.company_settings AS s (org_id, currency, fiscal_year_start_month, sales_threshold)
  VALUES ($1, $2, $3, $4)
  ON CONFLICT (org_id) DO UPDATE SET
    currency = coalesce(excluded.currency, s.currency),
    fiscal_year_start_month = coalesce(excluded.fiscal_year_start_month, s.fiscal_year_start_month),
    sales_threshold = coalesce(excluded.sales_threshold, s.sales_threshold),
    updated_at = now()
  RETURNING ${COLUMNS}`;

export async function readSettings(ctx: ServerContext): Promise<CompanySettings> {
  const tenant = requireTenant(ctx);
  const key = tenantKey(tenant, "settings");
  // Checked like any other input: an older version may have saved another shape.
  const cached = settingsSchema.safeParse(await cache(tenant, "read", () => env.TENANT_CACHE.get(key, "json")));
  if (cached.success) return cached.data;

  const settings = await forTenant(ctx, async (c, orgId) => {
    const { rows } = await c.query<CompanySettings>(READ_SQL, [orgId]);
    // Can only happen if both guards failed. Never pick one of several companies.
    if (rows.length > 1) throw new Error("more than one company's settings came back");
    return rows[0] ?? { currency: null, fiscalYearStartMonth: null, salesThreshold: null };
  });
  await cache(tenant, "save", () => env.TENANT_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }));
  return settings;
}

/**
 * The company's currency, to label amounts in another tool's answer. A label
 * isn't worth failing for: if the settings can't be read, it is null (unknown).
 */
export async function readCurrency(ctx: ServerContext): Promise<string | null> {
  try {
    return (await readSettings(ctx)).currency;
  } catch (error) {
    const { orgId, requestId } = requireTenant(ctx);
    console.error({ orgId, requestId, settings: "currency", error: errorCode(error) });
    return null;
  }
}

/** Changes only the settings given. The caller must have checked that the user is an admin. */
export async function saveSettings(ctx: ServerContext, changes: Partial<CompanySettings>): Promise<CompanySettings> {
  const tenant = requireTenant(ctx);
  const saved = await forTenant(
    ctx,
    async (c, orgId) =>
      (
        await c.query<CompanySettings>(UPDATE_SQL, [
          orgId,
          changes.currency ?? null,
          changes.fiscalYearStartMonth ?? null,
          changes.salesThreshold ?? null,
        ])
      ).rows[0]!,
    { write: true },
  );
  // After the commit, so nobody can cache the old value again in between.
  await cache(tenant, "clear", () => env.TENANT_CACHE.delete(tenantKey(tenant, "settings")));
  return saved;
}

/** KV is only a copy, so a KV problem is logged and never fails the call. */
async function cache<T>({ orgId, requestId }: TenantContext, action: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (error) {
    console.error({ orgId, requestId, cache: action, error: errorCode(error) });
    return null;
  }
}
