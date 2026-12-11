import { McpServer } from "@modelcontextprotocol/server";
import { registerGetTime } from "./tools/get-time";
import { registerGreet } from "./tools/greet";

/**
 * The per-request factory. createMcpHandler calls this once for every request,
 * so each request gets its own McpServer and nothing is shared between users.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
