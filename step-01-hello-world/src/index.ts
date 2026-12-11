import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Built once per isolate. The handler holds only the factory and its options,
// never anything about a request: every request gets a fresh McpServer from
// createServer(). The MCP endpoint is served at /mcp (Streamable HTTP).
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

// A Worker's default export is an object whose fetch method handles every request.
export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
