import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Built once per isolate. The handler holds only the factory and its options,
// never anything about a request: every request gets a fresh McpServer from
// createServer(). The MCP endpoint is served at /mcp (Streamable HTTP).
//
// The handler's notify controls publish list-changed notifications to the
// subscriptions/listen streams this handler holds open. The factory reads
// mcpHandler only when a request arrives, after it has been assigned.
const mcpHandler: StatelessMcpHandler = createMcpHandler(() => createServer(mcpHandler.notify), {
  route: "/mcp",
});

// A Worker's default export is an object whose fetch method handles every request.
export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
