import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { createTestUser, MCP_URL } from "./helpers";

// Every /mcp call now needs a signed-in user (step 4).
let token: string;
beforeAll(async () => {
  ({ token } = await createTestUser());
});

// Same two protocol eras as notes.test.ts: modern requests describe themselves
// in _meta and the Mcp-Method / Mcp-Name headers; legacy ones don't.
type Era = "2026-07-28" | "2025-11-25";
const ERAS: Era[] = ["2026-07-28", "2025-11-25"];

interface RpcResponse<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

let nextId = 1000;

const meta = (era: Era) => ({
  "io.modelcontextprotocol/protocolVersion": era,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
});

function request(era: Era, method: string, params: Record<string, unknown>, name?: string): Promise<Response> {
  const modern = era === "2026-07-28";
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host; the MCP handler checks it on localhost.
      host: "localhost:8787",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": era,
      ...(modern ? { "mcp-method": method, ...(name ? { "mcp-name": name } : {}) } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: { ...params, ...(modern ? { _meta: meta(era) } : {}) },
    }),
  });
}

async function rpc<T>(era: Era, method: string, params: Record<string, unknown>, name?: string): Promise<RpcResponse<T>> {
  const response = await request(era, method, params, name);
  expect(response.status).toBe(200);
  // A reply is either plain JSON or a one-message SSE stream ("data: {...}").
  const text = await response.text();
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(dataLine ? dataLine.slice("data: ".length) : text) as RpcResponse<T>;
}

async function createNote(era: Era, title: string, body: string, category = "customer"): Promise<string> {
  const created = await rpc<{ structuredContent: { note: { id: string } } }>(
    era,
    "tools/call",
    { name: "create_note", arguments: { title, body, category } },
    "create_note",
  );
  return created.result!.structuredContent.note.id;
}

interface ReadResult {
  contents: { uri: string; mimeType: string; text: string }[];
  ttlMs?: number;
  cacheScope?: string;
}

describe("note resources", () => {
  it("publishes the note://{id} template", async () => {
    const res = await rpc<{ resourceTemplates: { name: string; uriTemplate: string; mimeType: string }[] }>(
      "2026-07-28",
      "resources/templates/list",
      {},
    );
    expect(res.result?.resourceTemplates).toContainEqual(
      expect.objectContaining({ name: "note", uriTemplate: "note://{id}", mimeType: "text/markdown" }),
    );
  });

  it.each(ERAS)("lists a new note and reads its text (%s)", async (era) => {
    const id = await createNote(era, "Ali Traders quote", "Quote 200 units by Friday.");
    const uri = `note://${id}`;

    const listed = await rpc<{ resources: { uri: string; name: string; mimeType: string }[] }>(era, "resources/list", {});
    expect(listed.result?.resources).toContainEqual(
      expect.objectContaining({ uri, name: "Ali Traders quote", mimeType: "text/markdown" }),
    );

    const read = await rpc<ReadResult>(era, "resources/read", { uri }, uri);
    const content = read.result?.contents[0];
    expect(content?.uri).toBe(uri);
    expect(content?.text).toContain("# Ali Traders quote");
    expect(content?.text).toContain("Quote 200 units by Friday.");
    expect(content?.text).toContain("Category: customer");
  });

  it("marks note reads as private and uncached", async () => {
    const id = await createNote("2026-07-28", "Private", "Only for this user.");
    const uri = `note://${id}`;
    const read = await rpc<ReadResult>("2026-07-28", "resources/read", { uri }, uri);
    expect(read.result?.cacheScope).toBe("private");
    expect(read.result?.ttlMs).toBe(0);
  });

  it("drops a deleted note from the list", async () => {
    const era: Era = "2026-07-28";
    const id = await createNote(era, "Short-lived", "Delete me.");
    await rpc(era, "tools/call", { name: "delete_note", arguments: { id } }, "delete_note");
    const listed = await rpc<{ resources: { uri: string }[] }>(era, "resources/list", {});
    expect(listed.result?.resources.map((r) => r.uri)).not.toContain(`note://${id}`);
  });

  // A miss is a -32602 error carrying the URI, never an empty contents array.
  it.each([
    ["a note that does not exist", `note://${crypto.randomUUID()}`],
    ["a URI that is not a note ID", "note://not-a-uuid"],
  ])("refuses to read %s", async (_label, uri) => {
    for (const era of ERAS) {
      const read = await rpc<ReadResult>(era, "resources/read", { uri }, uri);
      expect(read.result).toBeUndefined();
      expect(read.error?.code).toBe(-32602);
      expect(read.error?.data?.uri).toBe(uri);
    }
  });
});

// The list-changed notification itself is checked by hand with curl against
// npm run dev (see NOTES.md). Here, the test harness runs every fetch as its own
// request and refuses to let one request write into another request's stream
// ("Cannot perform I/O on behalf of a different request"), so an open
// subscriptions/listen stream can't receive it inside Vitest.
describe("subscriptions/listen", () => {
  it("acknowledges a resources list-changed subscription", async () => {
    const listen = await request("2026-07-28", "subscriptions/listen", { notifications: { resourcesListChanged: true } });
    expect(listen.status).toBe(200);
    const reader = listen.body!.pipeThrough(new TextDecoderStream()).getReader();
    try {
      const { value } = await reader.read();
      expect(value).toContain("notifications/subscriptions/acknowledged");
      expect(value).toContain('"resourcesListChanged":true');
    } finally {
      await reader.cancel();
    }
  });
});

interface PromptResult {
  description: string;
  messages: { role: string; content: { type: string; text: string } }[];
}

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const res = await rpc<{ prompts: { name: string; arguments?: { name: string; required?: boolean }[] }[] }>(
      "2026-07-28",
      "prompts/list",
      {},
    );
    const prompt = res.result?.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag" })]);
    expect(prompt?.arguments?.[0]?.required).not.toBe(true);
  });

  it.each(ERAS)("points the model at the notes tools and resources (%s)", async (era) => {
    const res = await rpc<PromptResult>(era, "prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const text = res.result?.messages[0]?.content.text ?? "";
    expect(res.result?.messages[0]?.role).toBe("user");
    expect(text).toContain("all of my notes");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://{id}");
  });

  it("narrows the summary to one category", async () => {
    const res = await rpc<PromptResult>(
      "2026-07-28",
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "supplier" } },
      "summarize_notes",
    );
    expect(res.result?.description).toContain("supplier");
    expect(res.result?.messages[0]?.content.text).toContain('category is "supplier"');
  });

  it.each(ERAS)("refuses a tag that is not a category (%s)", async (era) => {
    const res = await rpc<PromptResult>(
      era,
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "gossip" } },
      "summarize_notes",
    );
    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toContain("use one of customer, order, supplier or general");
  });
});
