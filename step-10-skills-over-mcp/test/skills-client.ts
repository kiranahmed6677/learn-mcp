import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { exports } from "cloudflare:workers";
import { MCP_URL } from "./helpers";

/** Connects as an app does, for a signed-in user, straight to the Worker under test. Close the client afterwards. */
export async function connectApp(token: string): Promise<{ client: Client; skills: SkillsClient }> {
  const client = new Client({ name: "vitest", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("authorization", `Bearer ${token}`);
        headers.set("host", "localhost:8787");
        return exports.default.fetch(new Request(url, { ...init, headers }));
      },
    }),
  );
  return { client, skills: new SkillsClient(client) };
}
