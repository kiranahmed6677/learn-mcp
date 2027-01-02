import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { embedder } from "../embeddings/embed";
import { DOCUMENT_NAME, LIMITS, parsePolicy, PolicyFormatError, type Policy } from "../policies/parse";
import { savePolicy } from "../policies/save";
import { requireTenant } from "../tenant/context";
import { adminOnly, databaseError, logToolError, toolError } from "./errors";
import { writeLimit } from "./write-limit";

const TOOL = "add_policy_document";

const inputSchema = z.strictObject({
  document: z
    .string()
    .trim()
    .regex(DOCUMENT_NAME, { error: "use a name like credit-terms.md: lowercase letters, digits and -, ending in .md" })
    .describe("The document's name, such as returns.md. A name the company already uses replaces that document."),
  text: z
    .string()
    .max(LIMITS.characters, { error: `use ${LIMITS.characters} characters or fewer: split the policy into two documents` })
    .describe(
      'The whole document, word for word as the user gave it. Line 1 is the title, such as "# Returns". Then one numbered rule per line, such as "1. Unopened items can come back." Empty lines and "## headings" are allowed.',
    ),
});

const outputSchema = z.object({
  document: z.string(),
  title: z.string(),
  rules: z.number().int().describe("How many rules were saved. Each can now be found and cited by its line."),
  replacedRules: z.number().int().describe("How many rules of an earlier version were removed. 0 means the document is new."),
});

export function registerAddPolicyDocument(server: McpServer): void {
  server.registerTool(
    TOOL,
    {
      title: "Add or replace a policy document",
      description:
        "Save one of the user's company's policy documents, so search_sales_policy can find its rules for everyone in the company. Admins only: for a member, this returns a 403 error. If the company already has a document with this name, the whole old version is replaced and can't be brought back, so give the complete text, not only the changed rules. First show the user the document's name and full text, and call this only after they agree. Don't write or change a rule yourself unless the user asked for it. Each rule must be on one numbered line.",
      inputSchema,
      outputSchema,
      // It replaces the old version, so it is destructive; the same call twice changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document, text }, ctx) => {
      const limited = await writeLimit(ctx, TOOL);
      if (limited) return limited;
      const tenant = requireTenant(ctx);
      // Before the work, so a member's call costs no embeddings.
      const refused = adminOnly(tenant, "add or replace its policies");
      if (refused) return refused;

      let policy: Policy;
      try {
        policy = parsePolicy(text);
      } catch (error) {
        if (error instanceof PolicyFormatError) return toolError(`Nothing was saved. ${error.message}`);
        throw error;
      }

      const { embed, model } = embedder();
      let embeddings: number[][];
      try {
        // Before the transaction, so it doesn't stay open while the model answers.
        embeddings = await embed(policy.rules.map((r) => r.content));
      } catch (error) {
        logToolError(tenant, TOOL, error); // the error's type only, never the policy's text
        return toolError("The rules couldn't be prepared for search just now, so nothing was saved. Any earlier version is unchanged. Try again in a moment.");
      }

      try {
        const { replacedRules } = await forTenant(ctx, (c, orgId) => savePolicy(c, orgId, document, policy, embeddings, model), { write: true });
        const result = { document, title: policy.title, rules: policy.rules.length, replacedRules };
        const what = replacedRules > 0 ? `Replaced ${document}: ${replacedRules} old rule(s) removed, ${result.rules} saved.` : `Added ${document} with ${result.rules} rule(s).`;
        return { content: [{ type: "text", text: `${what} Everyone in the company can search it now.` }], structuredContent: result };
      } catch (error) {
        return databaseError(tenant, TOOL, error, "Use search_sales_policy to see which version is saved before trying again.");
      }
    },
  );
}
