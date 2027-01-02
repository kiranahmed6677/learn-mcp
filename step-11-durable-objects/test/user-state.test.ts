import { evictDurableObject } from "cloudflare:test";
import type { ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Draft, DraftChanges } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant/context";
import { userState } from "../src/tenant/user-state";

// Storage is kept between the tests of one file, so every test uses new IDs.
const id = () => crypto.randomUUID();

/** What a tool gets for a signed-in user: src/index.ts puts the tenant in authInfo. */
function signedIn(orgId: string, userId: string, more: Partial<TenantContext> = {}): ServerContext {
  const tenant: TenantContext = { orgId, userId, role: "member", tier: "shared", requestId: id(), ...more };
  return { http: { authInfo: { extra: { tenant } } } } as unknown as ServerContext;
}

/** Changes the draft, and expects the object to accept it. */
async function change(mine: ReturnType<typeof userState>, changes: DraftChanges): Promise<Draft> {
  const result = await mine.updateDraft(changes);
  if (!result.ok) throw new Error(result.reason);
  return result.draft;
}

describe("whose object it is", () => {
  it("the same user ID in two companies never shares an object", async () => {
    const userId = id();
    const inA = userState(signedIn(id(), userId));
    const inB = userState(signedIn(id(), userId));
    expect(inA.id.equals(inB.id)).toBe(false);

    await inA.updateDraft({ customer: "A's customer", items: [{ product: "Rice", quantity: 3 }] });
    expect(await inB.readDraft()).toBeNull();

    // Nor can one change or clear the other's.
    await inB.updateDraft({ customer: "B's customer" });
    expect(await inB.clearDraft()).toBe("cleared");
    expect(await inA.readDraft()).toMatchObject({ customer: "A's customer", items: [{ product: "Rice", quantity: 3 }] });
  });

  it("two users of one company have their own drafts", async () => {
    const orgId = id();
    await userState(signedIn(orgId, id())).updateDraft({ customer: "One Mart" });
    expect(await userState(signedIn(orgId, id())).readDraft()).toBeNull();
  });

  it("the same user finds the draft in the next request, with another role too", async () => {
    const [orgId, userId] = [id(), id()];
    await userState(signedIn(orgId, userId)).updateDraft({ customer: "One Mart" });
    expect(await userState(signedIn(orgId, userId, { role: "admin" })).readDraft()).toMatchObject({ customer: "One Mart" });
  });

  it("an ID that holds the separator can't reach another user's object", () => {
    const [orgId, userId] = [id(), id()];
    const real = userState(signedIn(orgId, userId));
    expect(userState(signedIn(`${orgId}:user:${userId}`, "x")).id.equals(real.id)).toBe(false);
    expect(userState(signedIn(orgId, `${userId}:x`)).id.equals(real.id)).toBe(false);
    // The name that the two are made into, as TENANCY.md says.
    expect(env.USER_STATE.idFromName(`org:${orgId}:user:${userId}`).equals(real.id)).toBe(true);
  });

  it("refuses a request without a signed-in user", () => {
    expect(() => userState({} as ServerContext)).toThrow("no signed-in user");
  });
});

describe("the draft", () => {
  it("is still there after the object has left memory", async () => {
    const mine = userState(signedIn(id(), id()));
    const saved = await change(mine, { customer: "One Mart", orderDate: "2026-12-01", items: [{ product: "Rice", quantity: 3 }] });
    await evictDurableObject(mine);
    expect(await mine.readDraft()).toEqual(saved);
  });

  it("takes a quantity as the new total, so the same call twice changes nothing", async () => {
    const mine = userState(signedIn(id(), id()));
    const first = await change(mine, { items: [{ product: "Rice", quantity: 3 }, { product: "Tea", quantity: 1 }] });
    for (let i = 0; i < 2; i++) await mine.updateDraft({ items: [{ product: "RICE", quantity: 2 }] });
    const draft = await mine.readDraft();
    expect(draft?.items).toEqual([{ product: "RICE", quantity: 2 }, { product: "Tea", quantity: 1 }]);
    expect(draft?.id).toBe(first.id);
  });

  it("keeps every change when many arrive at the same moment", async () => {
    const mine = userState(signedIn(id(), id()));
    await Promise.all(Array.from({ length: 20 }, (_, i) => mine.updateDraft({ items: [{ product: `Product ${i}`, quantity: 1 }] })));
    expect((await mine.readDraft())?.items).toHaveLength(20);
  });

  it("gets a new ID after it was cleared", async () => {
    const mine = userState(signedIn(id(), id()));
    const old = await change(mine, { customer: "One Mart" });
    expect(await mine.clearDraft()).toBe("cleared");
    expect(await mine.clearDraft()).toBe("no draft");
    expect((await change(mine, { items: [] })).id).not.toBe(old.id);
  });

  it("ends a submit only for the draft it began with", async () => {
    const mine = userState(signedIn(id(), id()));
    const old = await change(mine, { customer: "One Mart", items: [{ product: "Rice", quantity: 1 }] });
    await mine.startSubmit();
    await mine.endSubmit(old.id, "saved");
    const next = await change(mine, { customer: "Two Mart" });
    await mine.endSubmit(old.id, "saved"); // an answer that arrives late
    expect(await mine.readDraft()).toEqual(next);
  });
});
