import type { ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { requireTenant } from "./context";

// The tenant router: the one place that turns a company into a business
// database. Only forTenant (src/db/client.ts) calls it, so no tool knows which
// tier its company is on (scripts/boundaries.test.ts checks that).

// Every dedicated database this server can reach. To add one: a Hyperdrive
// config in wrangler.jsonc, a line here, and one in scripts/tenant-databases.ts.
const DEDICATED: Record<string, () => Hyperdrive> = {
  HYPERDRIVE_ENTERPRISE: () => env.HYPERDRIVE_ENTERPRISE,
};

export interface TenantDatabase {
  /** The binding's name, safe to log. */
  name: string;
  connectionString: string;
}

/**
 * The database of the signed-in user's company.
 *
 * If an enterprise company's binding is missing or unknown, this throws. It
 * never falls back to the shared database: the company would seem to have lost
 * its data, and its new rows would land where its contract says they may not.
 */
export function tenantDatabase(ctx: ServerContext): TenantDatabase {
  const { tier } = requireTenant(ctx);
  if (tier === "shared") return { name: "HYPERDRIVE", connectionString: env.HYPERDRIVE.connectionString };

  // Read from the tenants table with the tier (loadTenant), never from input.
  const binding = ctx.http?.authInfo?.extra?.binding;
  // Object.hasOwn, so a name such as "constructor" isn't found by accident.
  if (typeof binding !== "string" || !Object.hasOwn(DEDICATED, binding)) {
    throw new Error("This company's dedicated database isn't set up.");
  }
  return { name: binding, connectionString: DEDICATED[binding]!().connectionString };
}
