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
      consentReferenceId: ({ session }) => {
        const orgId = session.activeOrganizationId;
        if (typeof orgId !== "string" || orgId === "") throw new Error("No company selected");
        return orgId;
      },
      // Show the picker only to someone in more than one company.
      // The explicit return type breaks a type loop: this callback uses `auth`,
      // whose type TypeScript works out from this very config.
      shouldRedirect: async ({ headers, isContinuation }): Promise<boolean> => {
        if (isContinuation) return false; // they just picked one
        const companies = await auth.api.listOrganizations({ headers });
        return companies.length > 1;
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
