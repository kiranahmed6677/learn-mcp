import type { CallToolResult } from "@modelcontextprotocol/server";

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
 * Logs the real database failure for us, and gives the model a safe, actionable
 * message. The real error can contain table names or SQL, which the model and
 * the user don't need to see.
 */
export function databaseError(tool: string, error: unknown, advice: string): CallToolResult {
  console.error(`${tool}: database call failed`, error);
  return toolError(`The sales database couldn't be reached. ${advice}`);
}
