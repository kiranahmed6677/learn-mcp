import type { CallToolResult } from "@modelcontextprotocol/server";
import { errorCode } from "../db/client";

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
 * Logs which tool failed and the error's code, and gives the model a safe,
 * actionable message. The full error can quote a customer's row or the SQL, so
 * it goes neither to the model nor to our logs (book lesson 19.10).
 */
export function databaseError(tool: string, error: unknown, advice: string): CallToolResult {
  console.error(`${tool}: database call failed`, errorCode(error));
  return toolError(`The sales database didn't complete the request. It may be waking up after a quiet time. ${advice}`);
}
