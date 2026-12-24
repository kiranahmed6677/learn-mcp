import { env } from "cloudflare:workers";
import { auth } from "../auth/auth";
import type { TenantContext } from "./context";

// Inviting and removing people, through Better Auth's own database adapter.
//
// Why not its endpoints: they want a signed-in browser session, and a tool call
// has the connector's token instead. So the checks those endpoints make are
// ours to make here: the tools check the admin role, and the company always
// comes from the tenant context. D1 has no row-level security, so every "where"
// below names the company.

const INVITATION_DAYS = 7;
const MAX_OPEN_INVITATIONS = 100;

interface Row {
  id: string;
}
interface Member extends Row {
  userId: string;
}

const adapter = async () => (await auth.$context).adapter;

export type InviteResult =
  | { ok: true; link: string; expiresAt: string; renewed: boolean }
  | { ok: false; reason: "already a member" | "too many invitations" };

/** Invites one email address, or renews its open invitation, so there is only one link. */
export async function inviteMember(tenant: TenantContext, email: string, role: "member" | "admin"): Promise<InviteResult> {
  const db = await adapter();
  if (await findMember(tenant, email)) return { ok: false, reason: "already a member" };

  const pending = [
    { field: "organizationId", value: tenant.orgId },
    { field: "status", value: "pending" },
  ];
  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
  const open = await db.findOne<Row>({ model: "invitation", where: [...pending, { field: "email", value: email }] });
  let id: string;
  if (open) {
    await db.update({
      model: "invitation",
      where: [{ field: "id", value: open.id }, { field: "organizationId", value: tenant.orgId }],
      update: { role, expiresAt, inviterId: tenant.userId },
    });
    id = open.id;
  } else {
    if ((await db.count({ model: "invitation", where: pending })) >= MAX_OPEN_INVITATIONS) return { ok: false, reason: "too many invitations" };
    const data = { organizationId: tenant.orgId, email, role, status: "pending", expiresAt, createdAt: new Date(), inviterId: tenant.userId };
    ({ id } = await db.create<typeof data, typeof data & Row>({ model: "invitation", data }));
  }
  const link = `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(id)}`;
  return { ok: true, link, expiresAt: expiresAt.toISOString(), renewed: open !== null };
}

export type RemoveResult = { ok: true; removed: "member" | "invitation" } | { ok: false; reason: "yourself" | "not found" };

/** Removes a person, and withdraws any open invitation for the same address. */
export async function removeMember(tenant: TenantContext, email: string): Promise<RemoveResult> {
  const db = await adapter();
  const member = await findMember(tenant, email);
  // The caller is an admin and stays, so a company always keeps one.
  if (member?.userId === tenant.userId) return { ok: false, reason: "yourself" };

  if (member) {
    const person = { field: "userId", value: member.userId };
    // First the membership: from here on, loadTenant refuses their next call.
    await db.deleteMany({ model: "member", where: [person, { field: "organizationId", value: tenant.orgId }] });
    // Then what would let their app keep asking: tokens and consent for this company only.
    for (const model of ["oauthRefreshToken", "oauthAccessToken", "oauthConsent"]) {
      await db.deleteMany({ model, where: [person, { field: "referenceId", value: tenant.orgId }] });
    }
    // And this company as the one chosen in their browser, so they can reconnect to another.
    await db.updateMany({
      model: "session",
      where: [person, { field: "activeOrganizationId", value: tenant.orgId }],
      update: { activeOrganizationId: null },
    });
  }
  const withdrawn = await db.deleteMany({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
  });
  if (member) return { ok: true, removed: "member" };
  return withdrawn > 0 ? { ok: true, removed: "invitation" } : { ok: false, reason: "not found" };
}

/** The person's membership in this company. Never says whether they have an account elsewhere. */
async function findMember(tenant: TenantContext, email: string): Promise<Member | null> {
  const db = await adapter();
  const user = await db.findOne<Row>({ model: "user", where: [{ field: "email", value: email }] });
  if (!user) return null;
  return db.findOne<Member>({
    model: "member",
    where: [{ field: "userId", value: user.id }, { field: "organizationId", value: tenant.orgId }],
  });
}
