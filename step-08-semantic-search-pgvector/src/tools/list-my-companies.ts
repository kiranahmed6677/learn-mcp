import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { requireTenant } from "../tenant/context";
import { logToolError, toolError } from "./errors";

const MAX_COMPANIES = 100;
const HOW_TO_SWITCH =
  "This connection works in one company only. To work in another one, the user must disconnect this connector, connect it again and choose that company while signing in. No tool can switch it.";

const inputSchema = z.strictObject({});
const outputSchema = z.object({
  companies: z.array(
    z.object({
      name: z.string(),
      role: z.string().describe("The user's role there, such as admin or member."),
      current: z.boolean().describe("True for the one company this connection works in."),
    }),
  ),
  howToSwitch: z.string(),
});

export function registerListMyCompanies(server: McpServer): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the Stockroom companies the signed-in user belongs to, with their role in each, and mark the one this connection works in. Use this when the user asks which company they are in, or wants to work in another one. It can't switch companies: the result explains how the user reconnects to do that.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      const me = requireTenant(ctx);
      let rows;
      try {
        // About the user, not one company, so it filters on the user from the token.
        ({ results: rows } = await env.AUTH_DB.prepare(
          `SELECT o."id", o."name", m."role"
             FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
            WHERE m."userId" = ? ORDER BY o."name", o."id" LIMIT ${MAX_COMPANIES}`,
        )
          .bind(me.userId)
          .all<{ id: string; name: string; role: string }>());
      } catch (error) {
        logToolError(me, "list_my_companies", error);
        return toolError("The company list couldn't be read. Try again in a moment.");
      }
      const companies = rows.map(({ id, name, role }) => ({ name, role, current: id === me.orgId }));
      const lines = companies.map((c) => `- ${c.name} (${c.role})${c.current ? ", this connection" : ""}`);
      return {
        content: [{ type: "text", text: `${lines.join("\n")}\n\n${HOW_TO_SWITCH}` }],
        structuredContent: { companies, howToSwitch: HOW_TO_SWITCH },
      };
    },
  );
}
