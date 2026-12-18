import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./options";

export const auth = betterAuth({
  ...buildAuthOptions({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
    companyPicker: {
      page: "/select-company",
      // The company becomes the consent's reference, which ends up as org_id in the token.
      consentReferenceId: async ({ session, user }) => {
        const active = session.activeOrganizationId;
        if (typeof active === "string" && active !== "") return active;
        // A brand-new account's first session is created before its personal
        // company, so it has no active company yet. Use the user's company from D1
        // (with more than one, the picker has already set the active one).
        const row = await env.AUTH_DB.prepare(
          `SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" LIMIT 1`,
        )
          .bind(user.id)
          .first<{ organizationId: string }>();
        if (!row) throw new Error("No company selected");
        return row.organizationId;
      },
      // Show the picker only to someone in more than one company.
      shouldRedirect: async ({ user, isContinuation }): Promise<boolean> => {
        if (isContinuation) return false; // they just picked one
        // Count companies straight from D1. Not auth.api with the request's headers:
        // on sign-up (and a first sign-in) the session cookie is only in the
        // response, so that call answered 401 "Unauthorized".
        const row = await env.AUTH_DB.prepare(`SELECT COUNT(*) AS "n" FROM "member" WHERE "userId" = ?`)
          .bind(user.id)
          .first<{ n: number }>();
        return (row?.n ?? 0) > 1;
      },
    },
  }),
  databaseHooks: {
    // Every new user gets a personal company, with themselves as admin.
    user: {
      create: {
        after: async (user) => {
          await auth.api.createOrganization({
            body: { name: `${user.name}'s company`, slug: `personal-${user.id.toLowerCase()}`, userId: user.id },
          });
        },
      },
    },
    // Each new session starts in one of the user's companies, so the picker
    // and consent always have a company to work with.
    session: {
      create: {
        before: async (session, ctx) => {
          const member = await ctx?.context.adapter.findOne<{ organizationId: string }>({
            model: "member",
            where: [{ field: "userId", value: session.userId }],
          });
          return { data: { ...session, activeOrganizationId: member?.organizationId ?? null } };
        },
      },
    },
  },
});
