import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";

// Who is calling, as every tool sees it. Built only from the verified token and
// the database, never from tool arguments.
export const identitySchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1), // the company chosen when the user connected
  role: z.enum(["member", "admin"]), // read from the database on this request
  clientId: z.string().min(1), // which app (Claude, ChatGPT, ...) made the call
});
export type Identity = z.infer<typeof identitySchema>;

// The claims we need. requireMcpAuth has already checked the token's signature,
// issuer, audience and expiry before this runs.
const claimsSchema = z.object({
  sub: z.string().min(1),
  org_id: z.string().min(1),
  azp: z.string().min(1),
});

export type IdentityResult =
  | { ok: true; identity: Identity }
  | { ok: false; reason: string };

/** Turns verified token claims into an Identity, checking membership in D1 now. */
export async function loadIdentity(claims: Record<string, unknown>, db: D1Database): Promise<IdentityResult> {
  const parsed = claimsSchema.safeParse(claims);
  if (!parsed.success) {
    return { ok: false, reason: "This connection has no company. Disconnect and reconnect the connector to choose one." };
  }
  const { sub: userId, org_id: orgId, azp: clientId } = parsed.data;

  // Looked up on every request, never cached and never taken from the token,
  // so removing or demoting someone takes effect on their very next call.
  const row = await db
    .prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) {
    return { ok: false, reason: "You are no longer a member of the company this connection uses. Reconnect to choose another." };
  }

  const role = toRole(row.role);
  if (!role) return { ok: false, reason: "Your role in this company doesn't allow using this server." };
  return { ok: true, identity: { userId, orgId, role, clientId } };
}

// Better Auth can store several roles as "admin,member". We only have two:
// admin (owner counts as admin, though we never assign it) and member.
function toRole(stored: string): Identity["role"] | null {
  const roles = stored.split(",").map((r) => r.trim());
  if (roles.includes("owner") || roles.includes("admin")) return "admin";
  if (roles.includes("member")) return "member";
  return null;
}

/** For tool handlers: the caller's identity, or an error if the request isn't signed in. */
export function requireIdentity(ctx: ServerContext): Identity {
  const parsed = identitySchema.safeParse(ctx.http?.authInfo?.extra?.identity);
  // Can't happen behind requireMcpAuth; failing loudly beats acting as nobody.
  if (!parsed.success) throw new Error("This request has no signed-in user.");
  return parsed.data;
}
