import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tenantObjectName } from "../src/tenant/names";
import { orderRefusedSchema, ORDER_REFUSED } from "../src/ui/shapes";
import { callToolAsIs as callTool, createTestUser, listTools, type TestUser, type ToolResult } from "./helpers";

// At most 20 write calls per user in any 60 seconds, counted in the user's own
// Durable Object and shared by all write tools.

afterEach(() => vi.restoreAllMocks());

const objectOf = (user: Pick<TestUser, "orgId" | "userId">) => env.USER_STATE.getByName(tenantObjectName(user));
const newObject = () => objectOf({ orgId: `org_${crypto.randomUUID()}`, userId: crypto.randomUUID() });
type UserObject = ReturnType<typeof objectOf>;

/** As if the user had made these calls, each so many milliseconds ago. Oldest first. */
const madeCalls = (object: UserObject, agesInMs: number[]) =>
  runInDurableObject(object, (_, state) => state.storage.kv.put("writeCalls", agesInMs.map((age) => Date.now() - age)));
const savedCalls = (object: UserObject) => runInDurableObject(object, (_, state) => state.storage.kv.get<number[]>("writeCalls") ?? []);
const textOf = (result: ToolResult) => result.content[0]?.text ?? "";

describe("simultaneous calls", () => {
  it("lets exactly 20 of 100 calls to the object through, all sent before any is answered", async () => {
    const object = newObject();
    const answers = await Promise.all(Array.from({ length: 100 }, () => object.takeWriteCall()));
    expect(answers.filter((a) => a.ok)).toHaveLength(20);
    expect(await savedCalls(object)).toHaveLength(20);
  });

  it("gives the last place to exactly one of two calls", async () => {
    for (let round = 0; round < 10; round++) {
      const object = newObject();
      await madeCalls(object, Array(19).fill(1000));
      const answers = await Promise.all([object.takeWriteCall(), object.takeWriteCall()]);
      expect(answers.map((a) => a.ok).sort()).toEqual([false, true]);
    }
  });

  it("lets exactly 20 of 25 tool calls through /mcp, over different tools", async () => {
    const user = await createTestUser("admin");
    const calls = [
      () => callTool(user.token, "add_to_draft", { customer: "One Mart" }),
      () => callTool(user.token, "clear_draft"),
      () => callTool(user.token, "remove_member", { email: "nobody@mart.example" }),
    ];
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => calls[i % calls.length]!()));
    const limited = results.filter((r) => textOf(r).startsWith("Too many changes"));
    expect(limited).toHaveLength(5);
    expect(await savedCalls(objectOf(user))).toHaveLength(20);
  });
});

describe("any 60 seconds", () => {
  it("frees one place at a time, as each call turns 60 seconds old", async () => {
    const object = newObject();
    await madeCalls(object, [60_000, ...Array(19).fill(1000)]);
    expect((await object.takeWriteCall()).ok).toBe(true);
    expect((await object.takeWriteCall()).ok).toBe(false);
  });

  it("says how long until the oldest call is 60 seconds old", async () => {
    const object = newObject();
    await madeCalls(object, [45_000, ...Array(19).fill(1000)]);
    const answer = await object.takeWriteCall();
    if (answer.ok) throw new Error("it should be refused");
    // 15, or 14 if this test itself was slow.
    expect(answer.retryAfterSeconds).toBeGreaterThanOrEqual(13);
    expect(answer.retryAfterSeconds).toBeLessThanOrEqual(15);
  });

  it("doesn't count refused calls, so a script that keeps trying isn't locked out for good", async () => {
    const object = newObject();
    await madeCalls(object, Array(20).fill(30_000));
    const before = await savedCalls(object);
    for (let i = 0; i < 5; i++) expect((await object.takeWriteCall()).ok).toBe(false);
    expect(await savedCalls(object)).toEqual(before);
  });
});

describe("the tools", () => {
  /** Input each write tool accepts, so only the limit can refuse the call. A new write tool must be added here. */
  const WRITES: Record<string, Record<string, unknown>> = {
    add_policy_document: { document: "limit.md", text: "# Limit\n1. A rule." },
    add_to_draft: { customer: "One Mart" },
    clear_draft: {},
    create_order: { customer: "One Mart", items: [{ product: "Tea", quantity: 1 }] },
    invite_member: { email: "new@mart.example" },
    remove_member: { email: "new@mart.example" },
    submit_draft: {},
    update_company_playbook: { monthlySalesTarget: 1000 },
    update_company_settings: { currency: "USD" },
  };

  it("every tool that writes is limited, and says when to try again; tools that read still work", async () => {
    const user = await createTestUser("admin");
    const tools = await listTools(user.token);
    expect(tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name).sort()).toEqual(Object.keys(WRITES).sort());

    await madeCalls(objectOf(user), Array(20).fill(0));
    for (const [tool, args] of Object.entries(WRITES)) {
      const result = await callTool(user.token, tool, args);
      expect(result.isError, tool).toBe(true);
      expect(textOf(result), tool).toMatch(/^Too many changes: .* at most 20 write calls in any 60 seconds\. This call changed nothing\. Wait \d+ second\(s\), then send the same call again\./);
    }
    expect((await callTool(user.token, "view_draft")).structuredContent).toEqual({ draft: null });
    expect((await callTool(user.token, "get_company_settings")).isError).toBeFalsy();
  });

  it("works again when the time it gave has passed", async () => {
    const user = await createTestUser("member");
    await madeCalls(objectOf(user), Array(20).fill(58_500));
    const refused = await callTool(user.token, "add_to_draft", { customer: "One Mart" });
    const seconds = Number(/Wait (\d+) second/.exec(textOf(refused))?.[1]);
    expect(seconds).toBeLessThanOrEqual(2);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    expect((await callTool(user.token, "add_to_draft", { customer: "One Mart" })).isError).toBeFalsy();
  });

  it("tells the order form to wait, because the order is certainly not saved", async () => {
    const user = await createTestUser("member");
    await madeCalls(objectOf(user), Array(20).fill(0));
    const result = (await callTool(user.token, "create_order", WRITES.create_order)) as ToolResult & { _meta?: Record<string, unknown> };
    expect(orderRefusedSchema.parse(result._meta?.[ORDER_REFUSED])).toEqual({ reason: "wait", retryAfterSeconds: expect.any(Number) });
  });

  it("is each user's own: a colleague, and the same user in another company, can still write", async () => {
    const user = await createTestUser("member");
    const colleague = await createTestUser("member", user.orgId);
    await madeCalls(objectOf(user), Array(20).fill(0));
    expect((await callTool(user.token, "clear_draft")).isError).toBe(true);
    expect((await callTool(colleague.token, "clear_draft")).isError).toBeFalsy();
    expect(await objectOf({ orgId: "org_elsewhere", userId: user.userId }).takeWriteCall()).toEqual({ ok: true });
  });

  it("refuses the write when the count can't be reached, and logs no data", async () => {
    const user = await createTestUser("member");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.USER_STATE, "getByName").mockImplementation(() => {
      throw new Error("object is down");
    });
    const result = await callTool(user.token, "create_order", WRITES.create_order);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("couldn't be checked just now. This call changed nothing. Wait 5 second(s)");
    expect(log.mock.calls).toEqual([[{ orgId: user.orgId, requestId: expect.any(String), tool: "create_order", error: "Error" }]]);
  });
});
