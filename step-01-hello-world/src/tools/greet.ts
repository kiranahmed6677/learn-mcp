import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// One schema gives the TypeScript type, the runtime check and the JSON Schema
// the model sees. Limits keep junk input out.
const inputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example \"Ayesha\"."),
});

const outputSchema = z.object({
  greeting: z.string().describe("The greeting, ready to show to the user."),
});

export function registerGreet(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a short, friendly greeting for a person by name. Use this when the user asks you to greet, welcome or say hello to someone. Do not use it for questions about the time or date; use get_time for those.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ name }) => {
      const output = { greeting: `Hello, ${name}! It's great to meet you.` };
      return {
        content: [{ type: "text", text: output.greeting }],
        structuredContent: output,
      };
    },
  );
}
