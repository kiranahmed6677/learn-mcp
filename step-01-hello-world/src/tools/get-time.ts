import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const inputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "An IANA timezone name, such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out to get the time in UTC.",
    ),
});

const outputSchema = z.object({
  timezone: z.string().describe("The IANA timezone the time is shown in."),
  iso: z.string().describe("The current instant in ISO 8601 format, in UTC."),
  formatted: z.string().describe("The local date and time in that timezone, for people to read."),
});

// A Worker has no meaningful "local" timezone, so UTC is the honest default.
const DEFAULT_TIMEZONE = "UTC";

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, optionally in a given IANA timezone (for example Asia/Karachi for Lahore or Karachi). Use this whenever the user asks what time or date it is anywhere. If no timezone is given, the time is returned in UTC.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        // Not idempotent: the answer changes every second.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const zone = timezone ?? DEFAULT_TIMEZONE;
      const now = new Date();

      let formatted: string;
      try {
        // Intl throws a RangeError for an unknown timezone; turn that into a
        // clear, recoverable error the model can fix by retrying.
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${zone}". Use an IANA name such as "Asia/Karachi" or "Europe/London", or leave timezone out for UTC.`,
            },
          ],
        };
      }

      const output = { timezone: zone, iso: now.toISOString(), formatted };
      return {
        content: [{ type: "text", text: `It is ${formatted} (${zone}).` }],
        structuredContent: output,
      };
    },
  );
}
