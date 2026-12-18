import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool, createTestUser, MCP_URL } from "./helpers";

/** Sends resources/list or resources/read as a signed-in user. */
async function resourceCall(
  token: string,
  method: "resources/list" | "resources/read",
  params: Record<string, unknown> = {},
): Promise<{
  result?: { resources?: { uri: string }[]; contents?: { text: string }[] };
  error?: { code: number; message: string };
}> {
  const uri = typeof params.uri === "string" ? params.uri : undefined;
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host; the MCP handler checks it on localhost.
      host: "localhost:8787",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(uri ? { "mcp-name": uri } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  return response.json();
}

async function createNoteAs(token: string): Promise<string> {
  const result = await callTool(token, "create_note", { title: "Private to A", body: "A's secret" });
  expect(result.isError).toBeFalsy();
  return result.structuredContent.note.id;
}

describe("each user sees only their own notes", () => {
  it("another user in the same company can't read, list or delete it", async () => {
    const alice = await createTestUser("admin");
    const bob = await createTestUser("member", alice.orgId);
    const id = await createNoteAs(alice.token);

    const read = await callTool(bob.token, "get_note", { id });
    expect(read.isError).toBe(true);
    expect(read.content[0].text).toContain("No note has the ID");

    const list = await callTool(bob.token, "list_notes");
    expect(list.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(id);

    const del = await callTool(bob.token, "delete_note", { id });
    expect(del.isError).toBe(true);
    // Alice's note is still there.
    expect((await callTool(alice.token, "get_note", { id })).isError).toBeFalsy();
  });

  it("another user can't see it as a note:// resource either", async () => {
    const alice = await createTestUser("admin");
    const bob = await createTestUser("member", alice.orgId);
    const id = await createNoteAs(alice.token);
    const uri = `note://${id}`;

    // Bob's resource list doesn't include Alice's note...
    const list = await resourceCall(bob.token, "resources/list");
    expect(list.result?.resources?.map((r) => r.uri)).not.toContain(uri);

    // ...and reading it by URI reports it as not found, without its text.
    const read = await resourceCall(bob.token, "resources/read", { uri });
    expect(read.result).toBeUndefined();
    expect(read.error?.code).toBe(-32602);
    expect(JSON.stringify(read)).not.toContain("A's secret");

    // Alice herself still reads it.
    const own = await resourceCall(alice.token, "resources/read", { uri });
    expect(own.result?.contents?.[0]?.text).toContain("A's secret");
  });

  it("a user in another company can't read it either", async () => {
    const alice = await createTestUser("admin");
    const carol = await createTestUser("admin"); // her own, different company
    const id = await createNoteAs(alice.token);
    expect((await callTool(carol.token, "get_note", { id })).isError).toBe(true);
  });
});

describe("list_company_members is admin-only", () => {
  it("refuses a member with a 403-style error", async () => {
    const { token } = await createTestUser("member");
    const result = await callTool(token, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Forbidden (403)");
  });

  it("lists only the admin's own company", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    const outsider = await createTestUser("admin"); // another company
    const result = await callTool(admin.token, "list_company_members");
    expect(result.isError).toBeFalsy();
    const ids = result.structuredContent.members.map((m: { userId: string }) => m.userId);
    expect(ids).toEqual(expect.arrayContaining([admin.userId, member.userId]));
    expect(ids).not.toContain(outsider.userId);
  });
});
