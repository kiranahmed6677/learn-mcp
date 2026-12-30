import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { WIDGETS } from "../src/ui/resources";
import { createTestUser, MCP_URL, rpc } from "./helpers";

// The widgets' pages, as a chat app fetches them. That they hold nothing of
// another company is checked in test/tenancy/.

const pages = Object.values(WIDGETS);

describe("widget pages", () => {
  it.each(pages)("$uri is served as an MCP Apps page", async ({ uri }) => {
    const { token } = await createTestUser("member");
    const { contents } = (await rpc(token, "resources/read", { uri })).message.result as { contents: { uri: string; mimeType: string; text: string }[] };
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app" });
    expect(contents[0]!.text).toMatch(/^<!doctype html>/i);
    expect(contents[0]!.text).toContain('<div id="root">');
  });

  it("have a version in their address, because chat apps keep old copies", () => {
    for (const { uri } of pages) expect(uri).toMatch(/^ui:\/\/stockroom\/[a-z-]+\/v[0-9]+\.html$/);
  });

  it("aren't given to somebody without a token", async () => {
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: { host: "localhost:8787", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: pages[0]!.uri } }),
    });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("<!doctype");
  });

  it("aren't given to somebody who was removed from the company", async () => {
    const { token, userId } = await createTestUser("member");
    expect((await rpc(token, "resources/read", { uri: pages[0]!.uri })).status).toBe(200);
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(userId).run();
    expect((await rpc(token, "resources/read", { uri: pages[0]!.uri })).status).toBe(403);
  });
});
