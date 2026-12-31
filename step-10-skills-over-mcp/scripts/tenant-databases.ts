// Every tenant database, and the git-ignored file with its connection strings.
// The migrations, `npm run dev` and the tests all use this one list.
//
// A Hyperdrive binding in wrangler.jsonc that is missing here would miss its
// migrations, so scripts/migrate-all.test.ts fails until it is added.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

export type Stage = "dev" | "live";

export const TENANT_DATABASES: { binding: string; files: Record<Stage, string> }[] = [
  // Most companies, in shared tables (Neon project learn-mcp-2).
  { binding: "HYPERDRIVE", files: { dev: ".dev.vars.dev", live: ".dev.vars.step10" } },
  // The enterprise company's own database (Neon project learn-mcp-enterprise).
  { binding: "HYPERDRIVE_ENTERPRISE", files: { dev: ".dev.vars.enterprise-dev", live: ".dev.vars.enterprise" } },
];

/** Reads one connection string per tenant database, or throws before anything is changed. */
export function readTenantUrls(
  stage: Stage,
  key: "DATABASE_URL" | "CONNECTOR_DATABASE_URL",
  root: string = path.join(import.meta.dirname, ".."),
): { binding: string; url: string }[] {
  const hosts = new Map<string, string>();
  return TENANT_DATABASES.map(({ binding, files }) => {
    const file = files[stage];
    const filePath = path.join(root, file);
    if (!existsSync(filePath)) throw new Error(`${file} doesn't exist. Make it from .dev.vars.dev.example.`);
    const url = parseEnv(readFileSync(filePath, "utf8"))[key];
    if (!url) {
      throw new Error(
        key === "DATABASE_URL"
          ? `${file} has no DATABASE_URL (the branch's owner connection string).`
          : `${file} has no CONNECTOR_DATABASE_URL. Run: npm run db:connector-password -- ${file}`,
      );
    }
    // Two companies' files with the same string is an easy copy-paste mistake.
    if (!URL.canParse(url)) throw new Error(`${file}: ${key} isn't a connection string.`);
    const host = new URL(url).hostname.replace("-pooler.", ".");
    const other = hosts.get(host);
    if (other) throw new Error(`${file} and ${other} point to the same database host. Each needs its own.`);
    hosts.set(host, file);
    return { binding, url };
  });
}
