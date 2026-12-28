import type { CallToolResult } from "@modelcontextprotocol/server";
import { errorCode } from "../db/client";
import type { TenantContext } from "../tenant/context";

/**
 * A tool error the model can read and act on. Returning isError: true (instead
 * of throwing) keeps the call alive and puts the message in front of the model,
 * so it can fix its input or try another tool. Always say what to do next.
 *
 * Invalid input never reaches our handlers: the SDK checks it against the Zod
 * schema first and returns an isError result naming the field. Each tool's
 * schema has custom messages that say how to fix it.
 */
export function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

/**
 * Logs the company, the request, the tool and the error's code, and gives the
 * model a safe, actionable message. The full error can quote a customer's row or the SQL, so
 * it goes neither to the model nor to our logs (book lesson 19.10).
 */
export function databaseError(tenant: TenantContext, tool: string, error: unknown, advice: string): CallToolResult {
  logToolError(tenant, tool, error);
  return toolError(`The sales database didn't complete the request. It may be waking up after a quiet time. ${advice}`);
}

/**
 * Null for an admin; for anyone else, the refusal to return. The role was read
 * from the member table on this very request, so a demotion counts at once.
 */
export function adminOnly({ role }: TenantContext, action: string): CallToolResult | null {
  if (role === "admin") return null;
  return toolError(`Forbidden (403): only admins of your company can ${action}. Your role is ${role}. Ask a company admin to do it.`);
}

/** One log line per failed call. The company comes first, so its lines are easy to find. */
export function logToolError({ orgId, requestId }: TenantContext, tool: string, error: unknown): void {
  console.error({ orgId, requestId, tool, error: errorCode(error) });
}
