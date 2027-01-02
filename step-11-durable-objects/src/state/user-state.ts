import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { MAX_ORDER_ITEMS } from "../ui/shapes";

// One Durable Object per user per company (src/tenant/user-state.ts picks it).
// It holds what must be exact right now but isn't a business record: the order
// this user is still building, and when they last wrote. Finished orders live in Neon.
//
// It isn't an MCP session. The /mcp handler stays stateless, and the same user
// finds the same draft in a new chat or another app.

/** At most this many write calls per user in any WRITE_WINDOW_MS. */
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;

const draftSchema = z.object({
  /** Stays the same while the draft is edited, so one draft can become only one order. */
  id: z.uuid(),
  customer: z.string().nullable(),
  /** YYYY-MM-DD, or null for the day it is submitted. */
  orderDate: z.string().nullable(),
  // No prices: Neon sets them when the order is saved.
  items: z.array(z.object({ product: z.string(), quantity: z.number().int().positive() })),
  /** Milliseconds since 1970, the last time the draft changed. */
  updatedAt: z.number(),
  /** True from the start of a submit until we know for certain how it ended. */
  submitting: z.boolean().default(false),
});
export type Draft = z.infer<typeof draftSchema>;

export interface DraftChanges {
  customer?: string;
  orderDate?: string;
  /** Each quantity is the product's new total, so the same call sent twice does no harm. 0 takes it out. */
  items?: Draft["items"];
}

// Expected refusals are returned, not thrown, so the tool can explain each one.
export type UpdateResult = { ok: true; draft: Draft } | { ok: false; reason: "submitting" | "too many products" };
export type ClearResult = "cleared" | "no draft" | "submitting";
export type SubmitStart =
  | { ok: true; id: string; customer: string; orderDate: string | null; items: Draft["items"] }
  | { ok: false; reason: "no draft" | "no customer" | "no products" };

export type WriteCall = { ok: true } | { ok: false; retryAfterSeconds: number };

export class UserState extends DurableObject<Env> {
  // Everything is read from storage, never kept in a field: Cloudflare can take
  // an idle object out of memory at any time.
  //
  // ctx.storage.kv is synchronous. With no await between reading and writing, no
  // other call can slip in between and lose a change.

  /**
   * Takes one of the user's places for a write call, or says how long to wait.
   *
   * It keeps the time of each accepted call instead of a count per minute. A
   * count that starts again every minute would let 40 calls through in two
   * seconds: 20 at the end of one minute and 20 at the start of the next.
   *
   * A refused call takes no place. Otherwise a script that keeps trying would
   * lock its user out for good.
   */
  takeWriteCall(): WriteCall {
    const now = Date.now();
    const recent = z.array(z.number()).parse(this.ctx.storage.kv.get("writeCalls") ?? []).filter((at) => now - at < WRITE_WINDOW_MS);
    if (recent.length >= WRITE_LIMIT) {
      // A place comes free when the oldest call is 60 seconds old. Rounded up, so waiting that long is enough.
      return { ok: false, retryAfterSeconds: Math.ceil((recent[0]! + WRITE_WINDOW_MS - now) / 1000) };
    }
    // No await since the read, so two calls can't both take the last place.
    this.ctx.storage.kv.put("writeCalls", [...recent, now]);
    return { ok: true };
  }

  /** The draft, or null when there is none. */
  readDraft(): Draft | null {
    const stored = this.ctx.storage.kv.get("draft");
    // parse, so a draft in a shape this version doesn't know fails loudly.
    return stored === undefined ? null : draftSchema.parse(stored);
  }

  /** Changes only what is given, and starts a draft if there is none. */
  updateDraft({ customer, orderDate, items = [] }: DraftChanges): UpdateResult {
    const before = this.readDraft();
    // The order may already be saved as it was. A change now would be lost
    // without a word, because submitting again gives that saved order back.
    if (before?.submitting) return { ok: false, reason: "submitting" };
    const newItems = withTotals(before?.items ?? [], items);
    if (newItems.length > MAX_ORDER_ITEMS) return { ok: false, reason: "too many products" };
    const draft = draftSchema.parse({
      id: before?.id ?? crypto.randomUUID(),
      customer: customer ?? before?.customer ?? null,
      orderDate: orderDate ?? before?.orderDate ?? null,
      items: newItems,
      updatedAt: Date.now(),
    });
    this.ctx.storage.kv.put("draft", draft);
    return { ok: true, draft };
  }

  clearDraft(): ClearResult {
    const draft = this.readDraft();
    if (!draft) return "no draft";
    // Its ID is the only way to find out whether the order was saved.
    if (draft.submitting) return "submitting";
    this.ctx.storage.kv.delete("draft");
    return "cleared";
  }

  /**
   * Checks that the draft is complete, marks it, and hands it over to be saved.
   * A draft that is already marked is handed over again, with the same ID: that
   * is how a submit whose answer was lost is finished.
   */
  startSubmit(): SubmitStart {
    const draft = this.readDraft();
    if (!draft) return { ok: false, reason: "no draft" };
    if (draft.customer === null) return { ok: false, reason: "no customer" };
    if (draft.items.length === 0) return { ok: false, reason: "no products" };
    this.ctx.storage.kv.put("draft", { ...draft, submitting: true });
    return { ok: true, id: draft.id, customer: draft.customer, orderDate: draft.orderDate, items: draft.items };
  }

  /**
   * Call it only when the end is certain: the order is saved, so the draft goes,
   * or nothing was saved, so the draft can be changed again. The ID makes sure
   * that a late call can't touch a newer draft.
   */
  endSubmit(id: string, outcome: "saved" | "not saved"): void {
    const draft = this.readDraft();
    if (draft?.id !== id) return;
    if (outcome === "saved") this.ctx.storage.kv.delete("draft");
    else this.ctx.storage.kv.put("draft", { ...draft, submitting: false });
  }
}

/** Replaces the quantity of a product already there, adds the others at the end, and drops those set to 0. */
function withTotals(items: Draft["items"], changes: Draft["items"]): Draft["items"] {
  const result = [...items];
  for (const change of changes) {
    // Upper or lower case doesn't matter, as in create_order.
    const at = result.findIndex((i) => i.product.toLowerCase() === change.product.toLowerCase());
    if (at === -1) result.push(change);
    else result[at] = change;
  }
  return result.filter((i) => i.quantity > 0);
}
