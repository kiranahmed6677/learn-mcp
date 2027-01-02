import type { ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type { UserState } from "../state/user-state";
import { requireTenant } from "./context";
import { tenantObjectName } from "./names";

/**
 * The signed-in user's own Durable Object in the company they connected with.
 * The only way to one (scripts/boundaries.test.ts checks that).
 *
 * It takes the request's context and no ID. The name is made from the company and
 * user in the verified token. A tool input is written by the model, which can be
 * tricked into sending somebody else's ID, and a Durable Object has no row-level
 * security behind it: whoever picks the name gets the draft.
 */
export function userState(ctx: ServerContext): DurableObjectStub<UserState> {
  return env.USER_STATE.getByName(tenantObjectName(requireTenant(ctx)));
}
