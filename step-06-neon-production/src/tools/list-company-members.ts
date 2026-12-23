import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { errorCode } from "../db/client";
import { toolError } from "./errors";

const inputSchema = z.object({
  limit: z
    .number()
    .int({ error: "use a whole number from 1 to 100" })
    .min(1, { error: "use a limit of at least 1" })
    .max(100, { error: "use a limit of 100 or less, and fetch more with offset" })
    .default(50)
    .describe("How many members to return, from 1 to 100. Defaults to 50."),
  offset: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe("The nextOffset from a previous result, to get the next page. Leave it out for the first page."),
});

const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string().describe("The member's role in the company, such as admin or member."),
  joinedAt: z.string().describe("When they joined the company (ISO 8601)."),
});

const outputSchema = z.object({
  members: z.array(memberSchema),
  nextOffset: z.number().int().nullable().describe("Pass this as offset for the next page, or null if there are no more."),
});

export function registerListCompanyMembers(server: McpServer): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the user's current Stockroom company, with each one's name, email, role and join date. Admins only: for a member, this returns a 403 error. Use this when an admin asks who is in their company or team.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, offset }, ctx) => {
      const me = requireIdentity(ctx);
      // The role was read from the member table on this very request, so a
      // demotion takes effect at once.
      if (me.role !== "admin") {
        return toolError(
          `Forbidden (403): only admins of your company can list its members. Your role is ${me.role}. Ask a company admin if you need this list.`,
        );
      }

      let rows;
      try {
        // The company comes from the verified token (me.orgId), never from input.
        // One extra row tells us whether there is another page.
        ({ results: rows } = await env.AUTH_DB.prepare(
          `SELECT m."userId", u."name", u."email", m."role", m."createdAt" AS "joinedAt"
             FROM "member" m JOIN "user" u ON u."id" = m."userId"
            WHERE m."organizationId" = ?
            ORDER BY m."createdAt", m."id"
            LIMIT ? OFFSET ?`,
        )
          .bind(me.orgId, limit + 1, offset)
          .all<z.infer<typeof memberSchema>>());
      } catch (error) {
        console.error("list_company_members: D1 query failed", errorCode(error));
        return toolError("The member list couldn't be read. Try again in a moment.");
      }

      const members = rows.slice(0, limit);
      const nextOffset = rows.length > limit ? offset + limit : null;
      const lines = members.map((m) => `- ${m.name} <${m.email}> (${m.role})`);
      let text = `${members.length} member(s):\n${lines.join("\n")}`;
      if (nextOffset !== null) text += "\nMore members are available: call again with the nextOffset.";

      return { content: [{ type: "text", text }], structuredContent: { members, nextOffset } };
    },
  );
}
