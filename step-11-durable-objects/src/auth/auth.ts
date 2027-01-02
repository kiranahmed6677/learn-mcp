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
        // Their companies right now: the one chosen in the browser may be one they
        // were removed from, and a token for it would only ever get a 403.
        const { results } = await env.AUTH_DB.prepare(`SELECT "organizationId" AS "id" FROM "member" WHERE "userId" = ?`)
          .bind(user.id)
          .all<{ id: string }>();
        const chosen = results.find((company) => company.id === session.activeOrganizationId);
        if (chosen) return chosen.id;
        // No valid choice. With one company there is nothing to choose (a brand-new
        // account's first session starts before its personal company exists). With
        // more, never guess: the picker sets one first.
        if (results.length === 1) return results[0]!.id;
        throw new Error("No company selected");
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
