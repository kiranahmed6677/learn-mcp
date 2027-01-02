import type { TenantContext } from "./context";

// Names for everything stored outside Postgres, where there is no row-level
// security: the name itself keeps the companies apart, so always build it here.

/**
 * A Workers KV key that belongs to one company:
 * tenantKey(tenant, "settings") is "org:<orgId>:settings".
 *
 * Each part is encoded, so a ":" inside one can't make two different lists of
 * parts end up as the same key.
 */
export function tenantKey(tenant: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  return ["org", encode(tenant.orgId), ...parts.map(encode)].join(":");
}

/** The name of a user's own Durable Object in one company: "org:<orgId>:user:<userId>". */
export function tenantObjectName(tenant: Pick<TenantContext, "orgId" | "userId">): string {
  return tenantKey(tenant, "user", tenant.userId);
}

function encode(part: string): string {
  // An empty company would put every company's entries under the same name.
  if (part === "") throw new Error("A tenant-scoped name can't have an empty part.");
  return encodeURIComponent(part);
}
