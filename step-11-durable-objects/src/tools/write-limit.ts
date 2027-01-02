import type { CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import { WRITE_LIMIT, WRITE_WINDOW_MS } from "../state/user-state";
import { requireTenant } from "../tenant/context";
import { userState } from "../tenant/user-state";
import { ORDER_REFUSED } from "../ui/shapes";
import { logToolError, toolError } from "./errors";

/**
 * Null when the call may go ahead; otherwise the refusal to return. Every tool
 * that writes asks this before anything else, so a refused call costs no query
 * and no embedding. test/write-limit.test.ts fails for a tool that forgets it.
 *
 * All of a user's write tools share one limit, in every chat and app.
 */
export async function writeLimit(ctx: ServerContext, tool: string): Promise<CallToolResult | null> {
  let retryAfterSeconds: number;
  try {
    const answer = await userState(ctx).takeWriteCall();
    if (answer.ok) return null;
    retryAfterSeconds = answer.retryAfterSeconds;
  } catch (error) {
    // No count, no write: a limit that opens when it fails is no limit.
    logToolError(requireTenant(ctx), tool, error);
    return refusal("The write limit couldn't be checked just now", 5);
  }
  return refusal(`Too many changes: each user can make at most ${WRITE_LIMIT} write calls in any ${WRITE_WINDOW_MS / 1000} seconds`, retryAfterSeconds);
}

function refusal(why: string, retryAfterSeconds: number): CallToolResult {
  return {
    ...toolError(
      `${why}. This call changed nothing. Wait ${retryAfterSeconds} second(s), then send the same call again. Until then, don't call any tool that changes data. Tools that only read still work.`,
    ),
    // For the order form, which shows a wait instead of "we don't know if it was saved".
    _meta: { [ORDER_REFUSED]: { reason: "wait", retryAfterSeconds } },
  };
}
