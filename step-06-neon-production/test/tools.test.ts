import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTestUser, MCP_URL } from "./helpers";

describe("tool list", () => {
  // The KV notes tools are gone in step 5; the read-only sales tools replace them.
  it("serves the sales tools and the admin tool, and marks the one that writes", async () => {
    const { token } = await createTestUser();
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: {
        // Real clients always send Host; the MCP handler checks it on localhost.
        host: "localhost:8787",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
          },
        },
      }),
    });
    // A reply is either plain JSON or a one-message SSE stream ("data: {...}").
    const text = await response.text();
    const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
    const body = JSON.parse(dataLine ? dataLine.slice("data: ".length) : text) as {
      result?: { tools: { name: string }[] };
    };
    const tools = body.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_sales_summary",
      "list_company_members",
      "list_orders",
    ]);
    // Clients use these hints to decide when to ask the user first.
    for (const tool of tools as { name: string; annotations?: Record<string, boolean> }[]) {
      if (tool.name === "create_order") {
        expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
      } else {
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      }
    }
  });
});
