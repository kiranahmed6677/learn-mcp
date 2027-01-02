import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireTenant } from "../tenant/context";
import { inviteMember, removeMember } from "../tenant/members";
import { adminOnly, logToolError, toolError } from "./errors";
import { writeLimit } from "./write-limit";

// Lower case, because that is how Better Auth stores every address.
const email = z.string().trim().toLowerCase().max(254).pipe(z.email({ error: "use a full email address, such as sara@example.com" }));

export function registerManageMembers(server: McpServer): void {
  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite a person to the user's company by email, as a member or an admin. Admins only: for a member, this returns a 403 error. The server sends no email: give the user the link in the result, so they can send it themselves. Inviting the same address again renews its open invitation. An admin can change settings and members, so confirm the address and role with the user first.",
      inputSchema: z.strictObject({
        email: email.describe("The address the person signs in with. Only an account with this address can accept."),
        role: z.enum(["member", "admin"]).default("member").describe("Their role in the company. Defaults to member."),
      }),
      outputSchema: z.object({
        email: z.string(),
        role: z.enum(["member", "admin"]),
        link: z.string().describe("The page where the person accepts. The user must send it to them."),
        expiresAt: z.string().describe("When the link stops working (ISO 8601)."),
        renewed: z.boolean().describe("True when an open invitation for this address was renewed."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, role }, ctx) => {
      const limited = await writeLimit(ctx, "invite_member");
      if (limited) return limited;
      const me = requireTenant(ctx);
      const refused = adminOnly(me, "invite people");
      if (refused) return refused;

      let result;
      try {
        result = await inviteMember(me, email, role);
      } catch (error) {
        logToolError(me, "invite_member", error);
        return toolError("The invitation couldn't be saved. Try again in a moment.");
      }
      if (!result.ok) {
        return toolError(
          result.reason === "already a member"
            ? `${email} is already in your company. list_company_members shows their role.`
            : "Your company has too many open invitations. Withdraw one with remove_member first.",
        );
      }
      const { link, expiresAt, renewed } = result;
      const text = `${renewed ? "Renewed the invitation for" : "Invited"} ${email} as ${role}. No email was sent: send them this link yourself. It works until ${expiresAt.slice(0, 10)}, only for a signed-in account with that address, and only once Stockroom has confirmed the address.\n${link}`;
      return { content: [{ type: "text", text }], structuredContent: { email, role, link, expiresAt, renewed } };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person from the user's company by email, or withdraw their open invitation. Admins only: for a member, this returns a 403 error. The person loses access on their next call. Their orders and other data stay. To undo it, they must be invited again, so confirm the address with the user first. An admin can't remove themselves.",
      inputSchema: z.strictObject({ email: email.describe("The person's email address, as list_company_members shows it.") }),
      outputSchema: z.object({ email: z.string(), removed: z.enum(["member", "invitation"]) }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }, ctx) => {
      const limited = await writeLimit(ctx, "remove_member");
      if (limited) return limited;
      const me = requireTenant(ctx);
      const refused = adminOnly(me, "remove people");
      if (refused) return refused;

      let result;
      try {
        result = await removeMember(me, email);
      } catch (error) {
        logToolError(me, "remove_member", error);
        return toolError("The removal may not be complete. Call remove_member again, then check list_company_members.");
      }
      if (!result.ok) {
        return toolError(
          result.reason === "yourself"
            ? "You can't remove yourself. Ask another admin of your company to do it."
            : `Nobody in your company has the address ${email}, and it has no open invitation. list_company_members shows who is in it.`,
        );
      }
      const text = result.removed === "member" ? `Removed ${email}. They lose access on their next call.` : `Withdrew the invitation for ${email}.`;
      return { content: [{ type: "text", text }], structuredContent: { email, removed: result.removed } };
    },
  );
}
