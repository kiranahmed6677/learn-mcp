import type { ServerContext } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "../db/client";

// Each company's playbook, in Neon under row-level security. An admin writes it
// and a model reads it, so it is kept as plain data with tight limits.
//
// There is no copy in KV, unlike the settings. An app checks the skill's text
// against a digest it got a moment earlier, and an old copy could make them differ.

// Characters that a person can't see but a model can read: control and format
// characters, line breaks and private-use ones. They could hide an instruction
// from the admin who approves the text. Two joiners stay, because Urdu needs them.
const HIDDEN = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\u{E0100}-\u{E01EF}]/u;

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1, { error: "don't leave a text empty" })
    .max(max, { error: `use ${max} characters or fewer` })
    .refine((text) => !HIDDEN.test(text), { error: "use one line, without control or hidden characters" });

export const targetSchema = z
  .number()
  .min(0.01, { error: "use an amount above zero" })
  .max(999_999_999_999, { error: "use an amount below one trillion" })
  .multipleOf(0.01, { error: "use at most two decimals" });

export const termsSchema = z
  .array(z.strictObject({ product: line(100).describe("The product's name."), term: line(200).describe("The company's term for it, in one line.") }))
  .max(20, { error: "use 20 product terms or fewer" })
  .refine((terms) => new Set(terms.map((t) => t.product.toLowerCase())).size === terms.length, { error: "give each product only once" });

export const stepsSchema = z.array(line(200)).max(10, { error: "use 10 sign-off steps or fewer" });

export const playbookSchema = z.object({
  currency: z.string().nullable().describe("The company's currency, from its settings. Null when it isn't set."),
  monthlySalesTarget: targetSchema.nullable().describe("The monthly sales total to reach, in the company's currency. Null when it isn't set."),
  productTerms: termsSchema.describe("The company's terms for products. Empty when none are set."),
  signOffSteps: stepsSchema.describe("Who must agree to what, in order. Empty when none are set."),
});
export type Playbook = z.infer<typeof playbookSchema>;

/** What an admin may change. A field left out stays as it is; null or an empty list clears it. */
export type PlaybookChanges = Partial<Omit<Playbook, "currency">>;

// Always one row, also for a company without a playbook or settings. The currency
// comes in the same query, so an amount never gets another moment's label.
const READ_SQL = `
  SELECT s.currency, p.monthly_sales_target::float8 AS "monthlySalesTarget",
         coalesce(p.product_terms, '[]') AS "productTerms", coalesce(p.sign_off_steps, '[]') AS "signOffSteps"
  FROM (SELECT 1) AS one_row
  LEFT JOIN sales.company_playbooks p ON p.org_id = $1
  LEFT JOIN sales.company_settings s ON s.org_id = $1`;

// $2 says whether a target was given, because null is a real value: it clears the target.
const SAVE_SQL = `
  INSERT INTO sales.company_playbooks AS p (org_id, monthly_sales_target, product_terms, sign_off_steps)
  VALUES ($1, $3, coalesce($4::jsonb, '[]'), coalesce($5::jsonb, '[]'))
  ON CONFLICT (org_id) DO UPDATE SET
    monthly_sales_target = CASE WHEN $2::boolean THEN excluded.monthly_sales_target ELSE p.monthly_sales_target END,
    product_terms = coalesce($4::jsonb, p.product_terms),
    sign_off_steps = coalesce($5::jsonb, p.sign_off_steps),
    updated_at = now()`;

async function read(c: Client, orgId: string): Promise<Playbook> {
  const { rows } = await c.query(READ_SQL, [orgId]);
  // Can only happen if both guards failed. Never pick one of several companies.
  if (rows.length !== 1) throw new Error("more than one company's playbook came back");
  // Checked again on the way out, so a row changed by hand can't skip the limits.
  return playbookSchema.parse(rows[0]);
}

/** The caller's company's playbook. All empty when nobody has set it. */
export function readPlaybook(ctx: ServerContext): Promise<Playbook> {
  return forTenant(ctx, read);
}

/** Changes only what is given. The caller must have checked that the user is an admin. */
export function savePlaybook(ctx: ServerContext, changes: PlaybookChanges): Promise<Playbook> {
  const json = (list?: unknown[]) => (list ? JSON.stringify(list) : null);
  return forTenant(
    ctx,
    async (c, orgId) => {
      await c.query(SAVE_SQL, [orgId, changes.monthlySalesTarget !== undefined, changes.monthlySalesTarget ?? null, json(changes.productTerms), json(changes.signOffSteps)]);
      return read(c, orgId);
    },
    { write: true },
  );
}

export function isEmpty(p: Playbook): boolean {
  return p.monthlySalesTarget === null && p.productTerms.length === 0 && p.signOffSteps.length === 0;
}
