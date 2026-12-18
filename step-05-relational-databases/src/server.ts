import { McpServer } from "@modelcontextprotocol/server";
import { registerListCompanyMembers } from "./tools/list-company-members";

/**
 * The per-request factory. createMcpHandler calls this once for every request,
 * so each request gets its own McpServer and nothing is shared between users.
 * Business data lives in Neon Postgres (src/db/client.ts); sign-in data in D1.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  // Admin-only: checks the caller's current role on every call.
  registerListCompanyMembers(server);

  // The read-only sales tools (describe_schema, answer_business_question,
  // compare_designs) are registered here once the schema exists.

  return server;
}
