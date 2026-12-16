import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createTestUser, MCP_URL } from "./helpers";

// Every /mcp call now needs a signed-in user (step 4).
let token: string;
beforeAll(async () => {
  ({ token } = await createTestUser());
});

// The handler serves two protocol eras:
// - modern (2026-07-28): each request describes itself. The protocol version and
//   client capabilities travel in _meta, and Mcp-Method / Mcp-Name repeat the
//   method and tool name as headers.
// - legacy (2025-11-25): older clients, which the handler still answers
//   statelessly. The SDK connects the server to a transport for each request,
//   so a server shared between requests fails here.
// We test both, because real clients use both today.
type Era = "2026-07-28" | "2025-11-25";
const ERAS: Era[] = ["2026-07-28", "2025-11-25"];

interface ToolResponse {
  jsonrpc: "2.0";
  id: number;
  result?: {
    isError?: boolean;
    content: { type: string; text: string }[];
    // The shape depends on the tool; each test reads the fields it needs.
    structuredContent?: Record<string, unknown>;
  };
  error?: { code: number; message: string };
}

let nextId = 1;

async function callTool(era: Era, name: string, args: Record<string, unknown>): Promise<ToolResponse> {
  const modern = era === "2026-07-28";
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host; the MCP handler checks it on localhost.
      host: "localhost:8787",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": era,
      ...(modern ? { "mcp-method": "tools/call", "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method: "tools/call",
      params: {
        name,
        arguments: args,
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
  expect(response.status).toBe(200);

  // A reply is either plain JSON or a one-message SSE stream ("data: {...}").
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(dataLine ? dataLine.slice("data: ".length) : text) as ToolResponse;
}

interface NoteResult {
  note: { id: string; title: string; body: string; category: string };
}

describe("tool list", () => {
  // The bad example in src/bad-examples/ must never be served.
  it("lists the four notes tools and the admin tool", async () => {
    const era: Era = "2026-07-28";
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: {
        // Real clients always send Host; the MCP handler checks it on localhost.
        host: "localhost:8787",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": era,
        "mcp-method": "tools/list",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method: "tools/list",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": era,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
          },
        },
      }),
    });
    const text = await response.text();
    const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
    const body = JSON.parse(dataLine ? dataLine.slice("data: ".length) : text) as {
      result?: { tools: { name: string }[] };
    };
    const names = body.result?.tools.map((t) => t.name).sort();
    expect(names).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
  });
});

describe("notes tools", () => {
  it.each(ERAS)("create, get, list and delete a note (%s)", async (era) => {
    const created = await callTool(era, "create_note", {
      title: "Call back Ali Traders",
      body: "They want a quote for 200 units by Friday.",
      category: "customer",
    });
    expect(created.result?.isError).not.toBe(true);
    const note = (created.result?.structuredContent as unknown as NoteResult).note;
    expect(note.title).toBe("Call back Ali Traders");
    expect(note.category).toBe("customer");

    const read = await callTool(era, "get_note", { id: note.id });
    expect((read.result?.structuredContent as unknown as NoteResult).note.body).toBe(
      "They want a quote for 200 units by Friday.",
    );

    const listed = await callTool(era, "list_notes", { limit: 50 });
    const ids = (listed.result?.structuredContent as { notes: { id: string }[] }).notes.map((n) => n.id);
    expect(ids).toContain(note.id);

    const deleted = await callTool(era, "delete_note", { id: note.id });
    expect(deleted.result?.isError).not.toBe(true);

    // Gone now, with an error the model can act on.
    const missing = await callTool(era, "get_note", { id: note.id });
    expect(missing.result?.isError).toBe(true);
    expect(missing.result?.content[0]?.text).toContain("list_notes");
  });

  it("defaults the category to general", async () => {
    const created = await callTool("2026-07-28", "create_note", { title: "Misc", body: "Something to remember." });
    expect((created.result?.structuredContent as unknown as NoteResult).note.category).toBe("general");
  });

  // Invalid input comes back as a tool error (not a JSON-RPC error or a crash),
  // naming the field and saying how to fix it, in both protocol eras.
  const invalidCases: [string, Record<string, unknown>, string][] = [
    ["create_note", { title: "Bad", body: "Wrong category.", category: "gossip" }, "use one of customer, order, supplier or general"],
    ["create_note", { title: "", body: "No title." }, "the title can't be empty"],
    ["create_note", { title: "x".repeat(101), body: "Long title." }, "shorten the title to 100 characters"],
    ["get_note", { id: "abc" }, "taken from list_notes or create_note"],
    ["delete_note", {}, "id"],
    ["list_notes", { limit: 500 }, "use a limit of 50 or less"],
  ];
  for (const era of ERAS) {
    it.each(invalidCases)(`explains invalid input to %s (${era}) %#`, async (tool, args, expected) => {
      const response = await callTool(era, tool, args);
      expect(response.error).toBeUndefined();
      expect(response.result?.isError).toBe(true);
      expect(response.result?.content[0]?.text).toContain(expected);
    });
  }

  // Local KV (Miniflare) accepts an unknown cursor instead of rejecting it, so
  // the "invalid or expired cursor" error can't be reached here. What we can
  // check is that a bad cursor never turns into a crash or a JSON-RPC error.
  it("survives a bad list_notes cursor", async () => {
    const response = await callTool("2026-07-28", "list_notes", { cursor: "not-a-real-cursor" });
    expect(response.error).toBeUndefined();
    expect(response.result).toBeDefined();
  });

  it("reports reading a note that does not exist", async () => {
    const response = await callTool("2026-07-28", "get_note", { id: crypto.randomUUID() });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("Use list_notes");
  });

  it("reports deleting a note that does not exist", async () => {
    const response = await callTool("2026-07-28", "delete_note", { id: crypto.randomUUID() });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain("nothing was deleted");
  });

  it.each(ERAS)("keeps 20 concurrent create_note calls apart (%s)", async (era) => {
    const titles = Array.from({ length: 20 }, (_, i) => `Note ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same isolate.
    const results = await Promise.all(
      titles.map((title) => callTool(era, "create_note", { title, body: `Body of ${title}` })),
    );

    // Each reply must carry its own caller's note, and nobody else's.
    const ids = new Set<string>();
    for (const [i, result] of results.entries()) {
      const note = (result.result?.structuredContent as unknown as NoteResult).note;
      expect(note.title).toBe(titles[i]);
      expect(note.body).toBe(`Body of ${titles[i]}`);
      ids.add(note.id);
    }
    expect(ids.size).toBe(20);
  });
});
