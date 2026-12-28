// Loads each company's policies, one passage per rule, and embeds them. It also
// embeds the company's product descriptions.
//
//   npm run embed -- dev                             the two demo companies
//   npm run embed -- live --shared <org-id> --enterprise <org-id>
//
// policies/shared goes to the shared database and policies/enterprise to the
// enterprise company's own. On live, give one company or both.
//
// Run it again after changing a policy, a description or the model: it replaces
// what was there. It connects as stockroom_connector, the Worker's own weak role,
// so row-level security also holds a mistake in this script.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import pg from "pg";
import { toVector, type Embedder } from "../src/embeddings/model.ts";
import { DOCUMENT_NAME, parsePolicy, type Policy } from "../src/policies/parse.ts";
import { savePolicy } from "../src/policies/save.ts";
import { describeTarget } from "./migrate.ts";
import { DEMO_ORG_ID, ORG_ID, setCompany } from "./seed-company.ts";
import { readTenantUrls } from "./tenant-databases.ts";
import { readWorkersAiLogin, workersAiOverHttp } from "./workers-ai.ts";

export const POLICIES_DIR = path.join(import.meta.dirname, "..", "policies");
/** The enterprise company of the demo data. It has policies but no products. */
export const DEMO_ENTERPRISE_ORG_ID = "org_demo_enterprise";

/** Reads and checks every document in a folder, before anything is embedded or saved. */
export function readPolicies(dir: string): { documentId: string; policy: Policy }[] {
  return readdirSync(dir)
    .sort()
    .map((file) => {
      if (!DOCUMENT_NAME.test(file)) throw new Error(`${file}: name policy files like credit-terms.md (lowercase letters, digits and -).`);
      try {
        return { documentId: file, policy: parsePolicy(readFileSync(path.join(dir, file), "utf8")) };
      } catch (error) {
        throw new Error(`${file}: ${(error as Error).message}`);
      }
    });
}

/** Loads one company, all of it or nothing. Returns how many passages and products it embedded. */
export async function embedCompany(
  connectionString: string,
  orgId: string,
  policies: { documentId: string; policy: Policy }[],
  embedder: Embedder,
): Promise<{ passages: number; products: number }> {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" doesn't look like an org id (letters, digits, - and _ only).`);
  // Before the transaction, so it doesn't stay open while the model answers.
  const embeddings = await embedder.embed(policies.flatMap(({ policy }) => policy.rules.map((r) => r.content)));

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("postgres client error", (error as { code?: string }).code ?? error.name));
  try {
    await client.connect();
    const products = await inCompany(client, orgId, async () => {
      const { rows } = await client.query<{ product_id: string; description: string }>(
        "SELECT product_id, description FROM sales.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
        [orgId],
      );
      return rows;
    });
    const described = products.length > 0 ? await embedder.embed(products.map((p) => p.description)) : [];

    await inCompany(client, orgId, async () => {
      let next = 0;
      for (const { documentId, policy } of policies) {
        await savePolicy(client, orgId, documentId, policy, embeddings.slice(next, (next += policy.rules.length)), embedder.model);
      }
      // The description must still be the one that was embedded a moment ago.
      const saved = await client.query(
        `UPDATE sales.products p SET description_embedding = d.embedding::vector, description_model = $2
         FROM unnest($3::bigint[], $4::text[], $5::text[]) AS d (product_id, description, embedding)
         WHERE p.org_id = $1 AND p.product_id = d.product_id AND p.description = d.description`,
        [orgId, embedder.model, products.map((p) => p.product_id), products.map((p) => p.description), described.map(toVector)],
      );
      if (saved.rowCount !== products.length) throw new Error("A product's description changed while it was being embedded. Run this again.");
    });
    return { passages: embeddings.length, products: products.length };
  } finally {
    await client.end();
  }
}

/** One transaction with the company set, as forTenant does in the Worker. */
export async function inCompany<T>(client: pg.Client, orgId: string, fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    await setCompany(client, orgId);
    const result = await fn();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { shared: { type: "string" }, enterprise: { type: "string" } },
    });
    const stage = positionals[0];
    if ((stage !== "dev" && stage !== "live") || positionals.length > 1) throw new Error("Usage: npm run embed -- dev|live [--shared <org-id>] [--enterprise <org-id>]");
    const chosen = values.shared !== undefined || values.enterprise !== undefined;
    if (stage === "live" && !chosen) throw new Error("On live, say which company: --shared <org-id>, --enterprise <org-id>, or both.");
    const companies: Record<string, { folder: string; orgId: string | undefined }> = {
      HYPERDRIVE: { folder: "shared", orgId: chosen ? values.shared : DEMO_ORG_ID },
      HYPERDRIVE_ENTERPRISE: { folder: "enterprise", orgId: chosen ? values.enterprise : DEMO_ENTERPRISE_ORG_ID },
    };
    // Everything that can be wrong with a file, before the first call.
    const databases = readTenantUrls(stage, "CONNECTOR_DATABASE_URL");
    const policies = Object.fromEntries(["shared", "enterprise"].map((folder) => [folder, readPolicies(path.join(POLICIES_DIR, folder))]));
    const embedder = workersAiOverHttp(readWorkersAiLogin());
    for (const { binding, url } of databases) {
      const company = companies[binding];
      if (!company) throw new Error(`${binding} has no policies folder in scripts/embed.ts.`);
      if (company.orgId === undefined) continue;
      const done = await embedCompany(url, company.orgId, policies[company.folder]!, embedder);
      console.log(`${company.orgId} on ${describeTarget(url)}: ${done.passages} passages and ${done.products} product descriptions, with ${embedder.model}`);
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
