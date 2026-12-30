import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

// Who is calling, and for which company. Built once per request, in src/index.ts,
// from the verified token and the database. Never from tool arguments.
export const tenantSchema = z.object({
  orgId: z.string().min(1), // the company the user chose when they connected
  userId: z.string().min(1),
  role: z.enum(["member", "admin"]), // read from the database on this request
  tier: z.enum(["shared", "enterprise"]), // where the company's data lives
  requestId: z.string().min(1), // made by the server, to trace one request in the logs
});
export type TenantContext = z.infer<typeof tenantSchema>;

// The claims we need. requireMcpAuth has already checked the token's signature,
// issuer, audience and expiry before this runs.
const claimsSchema = z.object({
  sub: z.string().min(1),
  org_id: z.string().min(1),
  azp: z.string().min(1), // which app (Claude, ChatGPT, ...) made the call
});

export type TenantResult =
  // binding is for the tenant router only, so it isn't part of the context.
  | { ok: true; tenant: TenantContext; binding: string | null; clientId: string }
  | { ok: false; reason: string };

/** Turns verified token claims into a TenantContext, checking membership in D1 now. */
export async function loadTenant(claims: Record<string, unknown>, db: D1Database): Promise<TenantResult> {
  const parsed = claimsSchema.safeParse(claims);
  if (!parsed.success) {
    return { ok: false, reason: "This connection has no company. Disconnect and reconnect the connector to choose one." };
  }
  const { sub: userId, org_id: orgId, azp: clientId } = parsed.data;

  // Looked up on every request, never cached and never taken from the token,
  // so removing or demoting someone takes effect on their very next call.
  // A company with no row in "tenants" is on the shared tier.
  const row = await db
    .prepare(
      `SELECT m."role", coalesce(t."tier", 'shared') AS "tier", t."binding"
         FROM "member" m LEFT JOIN "tenants" t ON t."org_id" = m."organizationId"
        WHERE m."userId" = ? AND m."organizationId" = ? LIMIT 1`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: string; binding: string | null }>();
  if (!row) {
    return { ok: false, reason: "You are no longer a member of the company this connection uses. Reconnect to choose another." };
  }

  const role = toRole(row.role);
  if (!role) return { ok: false, reason: "Your role in this company doesn't allow using this server." };
  // The table's CHECK allows only the two tiers; parse fails loudly on anything else.
  const tenant = tenantSchema.parse({ orgId, userId, role, tier: row.tier, requestId: crypto.randomUUID() });
  return { ok: true, tenant, binding: row.binding, clientId };
}

// Better Auth can store several roles as "admin,member". We only have two:
// admin (owner counts as admin, though we never assign it) and member.
function toRole(stored: string): TenantContext["role"] | null {
  const roles = stored.split(",").map((r) => r.trim());
  if (roles.includes("owner") || roles.includes("admin")) return "admin";
  if (roles.includes("member")) return "member";
  return null;
}

/**
 * For every tool, resource and prompt handler: the tenant context of this
 * request, or an error if the request isn't signed in. Membership decides which
 * company's data a call may touch; the role decides what it may do there.
 */
export function requireTenant(ctx: ServerContext): TenantContext {
  const parsed = tenantSchema.safeParse(ctx.http?.authInfo?.extra?.tenant);
  // Can't happen behind requireMcpAuth; failing loudly beats acting as nobody.
  if (!parsed.success) throw new Error("This request has no signed-in user.");
  return parsed.data;
}
