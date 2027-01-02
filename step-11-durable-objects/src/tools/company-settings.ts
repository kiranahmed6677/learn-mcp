import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireTenant } from "../tenant/context";
import { readSettings, saveSettings, settingsSchema, type CompanySettings } from "../tenant/settings";
import { adminOnly, databaseError } from "./errors";
import { writeLimit } from "./write-limit";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

const updateSchema = z
  .strictObject({
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .refine((c) => CURRENCIES.has(c), { error: "use a three-letter currency code, such as PKR or USD" })
      .optional()
      .describe("ISO 4217 code, such as PKR. It is only a label: amounts aren't converted."),
    fiscalYearStartMonth: z
      .number()
      .int({ error: "use a whole month number" })
      .min(1, { error: "use a month from 1 (January) to 12 (December)" })
      .max(12, { error: "use a month from 1 (January) to 12 (December)" })
      .optional()
      .describe("The month the fiscal year starts, from 1 (January) to 12 (December)."),
    salesThreshold: z
      .number()
      .min(0.01, { error: "use an amount above zero" })
      .max(999_999_999_999, { error: "use an amount below one trillion" })
      .multipleOf(0.01, { error: "use at most two decimals" })
      .optional()
      .describe("The monthly sales total worth an alert, in the company's currency."),
  })
  .refine((s) => Object.values(s).some((v) => v !== undefined), {
    error: "give at least one setting to change: currency, fiscalYearStartMonth or salesThreshold",
  });

function describe(s: CompanySettings): string {
  return [
    `Currency: ${s.currency ?? "not set"}`,
    `Fiscal year starts in: ${s.fiscalYearStartMonth === null ? "not set" : MONTHS[s.fiscalYearStartMonth - 1]}`,
    `Monthly sales threshold: ${s.salesThreshold === null ? "not set" : s.salesThreshold.toFixed(2)}`,
  ].join("\n");
}

export function registerCompanySettings(server: McpServer): void {
  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Get the user's company's settings: currency, the month its fiscal year starts, and its monthly sales threshold. Use this before naming a currency or talking about fiscal years. A setting can be null, which means nobody has set it: say so and don't guess.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_input, ctx) => {
      try {
        const settings = await readSettings(ctx);
        return { content: [{ type: "text", text: describe(settings) }], structuredContent: settings };
      } catch (error) {
        return databaseError(requireTenant(ctx), "get_company_settings", error, "Try again in a moment.");
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change the user's company's currency, fiscal year start or monthly sales threshold, for everyone in the company. Admins only: for a member, this returns a 403 error. Only the settings you give are changed. It replaces the old value, so first tell the user what will change and call it only after they agree.",
      inputSchema: updateSchema,
      outputSchema: settingsSchema,
      // It overwrites a value, so it is destructive; the same call twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (changes, ctx) => {
      const limited = await writeLimit(ctx, "update_company_settings");
      if (limited) return limited;
      const refused = adminOnly(requireTenant(ctx), "change its settings");
      if (refused) return refused;
      try {
        const settings = await saveSettings(ctx, changes);
        return { content: [{ type: "text", text: `Saved.\n${describe(settings)}` }], structuredContent: settings };
      } catch (error) {
        return databaseError(requireTenant(ctx), "update_company_settings", error, "Check get_company_settings before trying again.");
      }
    },
  );
}
