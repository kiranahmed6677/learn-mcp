import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DRAFT_LIFETIME_MS, WRITE_LIMIT, type Draft } from "../src/state/user-state";
import { tenantObjectName } from "../src/tenant/names";

// The alarm that deletes a draft nobody touched for 24 hours. runDurableObjectAlarm
// runs it now instead of waiting a day, so the tests make the draft older instead.

const HOUR = 60 * 60 * 1000;
const newObject = () => env.USER_STATE.getByName(tenantObjectName({ orgId: crypto.randomUUID(), userId: crypto.randomUUID() }));
type UserObject = ReturnType<typeof newObject>;

const ORDER = { customer: "One Mart", items: [{ product: "Rice", quantity: 3 }] };
const alarmOf = (object: UserObject) => runInDurableObject(object, (_, state) => state.storage.getAlarm());
const storedIn = (object: UserObject) => runInDurableObject(object, (_, state) => [...state.storage.kv.list()].map(([key]) => key));

/** As if the last change had been so long ago. The alarm's own time stays as it was. */
const makeOlder = (object: UserObject, age: number) =>
  runInDurableObject(object, (_, state) => {
    state.storage.kv.put("draft", { ...state.storage.kv.get<Draft>("draft")!, updatedAt: Date.now() - age });
  });

describe("when the alarm is set", () => {
  it("is 24 hours after the last change, and only a change moves it", async () => {
    const object = newObject();
    expect(await object.readDraft()).toBeNull();
    expect(await alarmOf(object)).toBeNull(); // nothing to clean up yet

    await object.updateDraft(ORDER);
    const first = (await object.readDraft())!.updatedAt + DRAFT_LIFETIME_MS;
    expect(await alarmOf(object)).toBe(first);

    await new Promise((resolve) => setTimeout(resolve, 20));
    await object.readDraft();
    await object.takeWriteCall();
    expect(await alarmOf(object)).toBe(first);

    await object.updateDraft({ customer: "Two Mart" });
    expect(await alarmOf(object)).toBeGreaterThan(first);
  });

  it("starts again with a submit, so the ID of an unclear submit is kept for another day", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await makeOlder(object, 23 * HOUR);
    await object.startSubmit();
    expect(await alarmOf(object)).toBeGreaterThan(Date.now() + 23 * HOUR);
    await runDurableObjectAlarm(object);
    expect(await object.readDraft()).toMatchObject({ submitting: true });
  });
});

describe("when the alarm runs", () => {
  it("deletes a draft of 24 hours and leaves nothing behind, though the object had left memory", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await makeOlder(object, DRAFT_LIFETIME_MS);
    await evictDurableObject(object); // no requests, so it sleeps
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await storedIn(object)).toEqual([]);
    expect(await alarmOf(object)).toBeNull();
    expect(await object.readDraft()).toBeNull();
  });

  it("keeps a draft that is younger, and comes back when that one is 24 hours old", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await makeOlder(object, 23 * HOUR);
    const draft = (await object.readDraft())!;
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await object.readDraft()).toEqual(draft);
    expect(await alarmOf(object)).toBe(draft.updatedAt + DRAFT_LIFETIME_MS);
  });

  it("does no harm when it runs again after a new draft was started", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await makeOlder(object, DRAFT_LIFETIME_MS);
    await runDurableObjectAlarm(object);
    await object.updateDraft({ customer: "Two Mart" });
    await runInDurableObject(object, (instance) => instance.alarm()); // the second run of the same alarm
    expect(await object.readDraft()).toMatchObject({ customer: "Two Mart" });
    expect(await alarmOf(object)).not.toBeNull();
  });

  it("deletes an unclear submit too, after 24 hours without another try", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await object.startSubmit();
    await makeOlder(object, DRAFT_LIFETIME_MS);
    await runDurableObjectAlarm(object);
    expect(await object.readDraft()).toBeNull();
  });

  it("never gives a user who is writing right now new places under the limit", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await makeOlder(object, DRAFT_LIFETIME_MS);
    for (let i = 0; i < WRITE_LIMIT; i++) await object.takeWriteCall();
    await runDurableObjectAlarm(object);
    expect(await object.readDraft()).toBeNull();
    expect((await object.takeWriteCall()).ok).toBe(false);

    // A minute later it comes back for the rest.
    expect(await alarmOf(object)).not.toBeNull();
    await runInDurableObject(object, (_, state) => state.storage.kv.put("writeCalls", [Date.now() - 61_000]));
    await runDurableObjectAlarm(object);
    expect(await storedIn(object)).toEqual([]);
  });

  it("cleans up after a draft that was cleared", async () => {
    const object = newObject();
    await object.updateDraft(ORDER);
    await object.clearDraft();
    expect(await runDurableObjectAlarm(object)).toBe(true);
    expect(await alarmOf(object)).toBeNull();
  });
});
