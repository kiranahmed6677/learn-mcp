import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, listTools, MCP_URL, rpc } from "./helpers";

// Skills over MCP, as an app uses them. SkillsClient is the SDK's own app side:
// like Claude, it refuses a file whose size, digest or frontmatter differs from
// its entry. That no company gets another's skill is checked in test/tenancy/.

const REVIEW = "skill://monthly-sales-review/SKILL.md";
const TEMPLATE = "references/summary-template.md";
const PRIVATE = { cacheScope: "private", ttlMs: 0 };

let token: string;
let client: Client;
let skills: SkillsClient;

beforeAll(async () => {
  ({ token } = await createTestUser("member"));
  client = new Client({ name: "vitest", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      // Straight to the Worker under test, as a signed-in member.
      fetch: (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("authorization", `Bearer ${token}`);
        headers.set("host", "localhost:8787");
        return exports.default.fetch(new Request(url, { ...init, headers }));
      },
    }),
  );
  skills = new SkillsClient(client);
});
afterAll(() => client?.close());

describe("skills", () => {
  it("are declared by the server, for the protocol version that has them", () => {
    expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(skills.supported).toBe(true);
  });

  it("are listed with their frontmatter and every file, but not their instructions", async () => {
    const { skills: listed, ...cache } = await skills.list();
    expect(listed.map((s) => s.uri)).toEqual([REVIEW]);
    expect(listed[0]!.frontmatter).toMatchObject({ name: "monthly-sales-review", metadata: { version: "1.0.0" } });
    expect((listed[0]!.resources as { uri: string }[]).map((r) => r.uri).sort()).toEqual([REVIEW, `skill://monthly-sales-review/${TEMPLATE}`]);
    expect(JSON.stringify(listed)).not.toContain("## Steps");
    expect(cache).toMatchObject(PRIVATE);
  });

  it("can be fetched and read, and every file matches its size and digest", async () => {
    const { skill, ...cache } = await skills.get(REVIEW);
    expect(cache).toMatchObject(PRIVATE);
    const main = await skills.read(skill);
    expect(main).toMatchObject({ verified: true, mimeType: "text/markdown" });
    expect(main.body).toContain("## Steps");
    const template = await skills.read(skill, TEMPLATE);
    expect(template.verified).toBe(true);
    expect(template.text).toContain("# Summary template");
  });

  it("are read as private too, so no shared cache keeps them", async () => {
    expect((await rpc(token, "resources/read", { uri: REVIEW })).message.result).toMatchObject(PRIVATE);
  });

  it.each([
    "skill://no-such-skill/SKILL.md",
    "skill://constructor/SKILL.md",
    `skill://monthly-sales-review/${TEMPLATE}`, // a file, not a skill
    "skill://monthly-sales-review",
  ])("skills/get refuses %s as unknown", async (uri) => {
    expect((await rpc(token, "skills/get", { uri })).message.error?.code).toBe(-32602);
  });

  it.each(["skill://no-such-skill/SKILL.md", "skill://monthly-sales-review/constructor", "skill://monthly-sales-review/references/other.md"])(
    "resources/read refuses %s as unknown",
    async (uri) => {
      expect((await rpc(token, "resources/read", { uri })).message.error?.code).toBe(-32602);
    },
  );

  it("name only tools that the same user is offered", async () => {
    const { skill } = await skills.get(REVIEW);
    const named = (await skills.read(skill)).text!.match(/`[a-z]+(?:_[a-z]+)+`/g)!.map((t) => t.slice(1, -1));
    const offered = (await listTools(token)).map((t) => t.name);
    for (const tool of named) expect(offered).toContain(tool);
  });

  it.each([
    ["skills/list", {}],
    ["skills/get", { uri: REVIEW }],
    ["resources/read", { uri: REVIEW }],
  ])("%s answers 401 without a valid token", async (method, params) => {
    const { status, text } = await rpc("not-a-real-token", method, params);
    expect(status).toBe(401);
    expect(text).not.toContain("monthly-sales-review");
  });
});
