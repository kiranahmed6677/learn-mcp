import { z } from "zod";
import type { TenantContext } from "./context";

/**
 * Who started a piece of background work. Every queue message, Workflow run,
 * task and event carries one (from step 12 on).
 *
 * It has no role on purpose: the work can run long after the request, so its
 * handler must read the user's membership and role again before it acts.
 */
export const tenantEnvelopeSchema = z.strictObject({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

/** The envelope for work started by this request. */
export function toEnvelope({ orgId, userId, requestId }: TenantContext): TenantEnvelope {
  return { orgId, userId, requestId };
}
