import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The handler serves two protocol eras:
// - modern (2026-07-28): each request describes itself. The protocol version and
//   client capabilities travel in _meta, and Mcp-Method / Mcp-Name repeat the
//   method and tool name as headers.
// - legacy (2025-11-25): older clients, which the handler still answers
//   statelessly. The SDK connects the server to a transport for each request,
//   so a server shared between requests fails here.
// We test both, because real clients use both today.
type Era = "2026-07-28" | "2025-11-25";

function callGreet(era: Era, id: number, name: string): Promise<Response> {
  const modern = era === "2026-07-28";
  return exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": era,
      ...(modern ? { "mcp-method": "tools/call", "mcp-name": "greet" } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        ...(modern
          ? {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": era,
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
              },
            }
          : {}),
      },
    }),
  });
}

interface GreetResponse {
  jsonrpc: "2.0";
  id: number;
  result?: {
    isError?: boolean;
    content: { type: string; text: string }[];
    structuredContent?: { greeting: string };
  };
  error?: { code: number; message: string };
}

// A reply is either plain JSON or a one-message SSE stream ("data: {...}").
async function readBody(response: Response): Promise<GreetResponse> {
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(dataLine ? dataLine.slice("data: ".length) : text) as GreetResponse;
}

describe("stateless server", () => {
  it.each<Era>(["2026-07-28", "2025-11-25"])(
    "keeps 20 concurrent greet calls apart (%s)",
    async (era) => {
      const names = Array.from({ length: 20 }, (_, i) => `User-${i + 1}`);

      // Fire all 20 at once, so they overlap inside the same isolate.
      const responses = await Promise.all(names.map((name, i) => callGreet(era, i + 1, name)));

      for (const [i, response] of responses.entries()) {
        const name = names[i];
        expect(response.status).toBe(200);

        const body = await readBody(response);
        expect(body.error).toBeUndefined();
        expect(body.id).toBe(i + 1);
        expect(body.result?.isError).not.toBe(true);

        // Each reply must carry its own caller's name, and nobody else's: an
        // exact match rules out any other caller's name leaking in.
        const greeting = body.result?.structuredContent?.greeting;
        expect(greeting).toBe(`Hello, ${name}! It's great to meet you.`);
        expect(body.result?.content[0]?.text).toBe(greeting);
      }
    },
  );
});
