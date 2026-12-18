import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createTestUser, MCP_URL } from "./helpers";

describe("tool list", () => {
  // The KV notes tools are gone in step 5; sales tools are added later.
  it("serves no notes tools", async () => {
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
    expect(body.result?.tools.map((t) => t.name).sort()).toEqual(["list_company_members"]);
  });
});
