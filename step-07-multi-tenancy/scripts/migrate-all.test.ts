import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateAll } from "./migrate-all.ts";
import { readTenantUrls, TENANT_DATABASES } from "./tenant-databases.ts";
import { createDatabase, dropDatabase, testServerUrl } from "./test-database.ts";

const serverUrl = testServerUrl();
let shared: { name: string; url: string };
let enterprise: { name: string; url: string };
let dir: string;

beforeAll(async () => {
  shared = await createDatabase(serverUrl, "step07_all_a_test");
  enterprise = await createDatabase(serverUrl, "step07_all_b_test");
  dir = await mkdtemp(path.join(tmpdir(), "migrate-all-"));
  await writeFile(path.join(dir, "0001_one.sql"), "CREATE TABLE one (id int PRIMARY KEY);");
});

afterAll(async () => {
  await Promise.all([dropDatabase(serverUrl, shared.name), dropDatabase(serverUrl, enterprise.name)]);
  await rm(dir, { recursive: true, force: true });
});

const quiet = () => {};
const both = () => [{ binding: "A", url: shared.url }, { binding: "B", url: enterprise.url }];

async function query(url: string, sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}
const applied = async (url: string) => (await query(url, "SELECT name FROM public.schema_migrations ORDER BY 1")).map((r) => r.name);

describe("migrating every tenant database", () => {
  it("brings all of them to the same migration, also when one was behind", async () => {
    await migrateAll([both()[0]!], dir, quiet); // B is now one behind
    await migrateAll(both(), dir, quiet);
    expect(await applied(shared.url)).toEqual(["0001_one.sql"]);
    expect(await applied(enterprise.url)).toEqual(["0001_one.sql"]);
  });

  it("says which databases are done when one fails, and can be run again", async () => {
    await writeFile(path.join(dir, "0002_two.sql"), "CREATE TABLE two (id int);");
    await query(enterprise.url, "CREATE TABLE two (id int)"); // makes 0002 fail on B only
    await expect(migrateAll([...both(), { binding: "C", url: shared.url }], dir, quiet)).rejects.toThrow(/B failed[\s\S]*Up to date: A\. Not tried: C\./);
    await query(enterprise.url, "DROP TABLE two");
    await migrateAll(both(), dir, quiet);
    expect(await applied(enterprise.url)).toEqual(await applied(shared.url));
  });
});

describe("the list of tenant databases", () => {
  it("has every Hyperdrive binding in wrangler.jsonc", async () => {
    const config = await readFile(path.join(import.meta.dirname, "..", "wrangler.jsonc"), "utf8");
    const bindings = [...config.matchAll(/"binding":\s*"(HYPERDRIVE\w*)"/g)].map((m) => m[1]);
    expect(TENANT_DATABASES.map((d) => d.binding).sort()).toEqual(bindings.sort());
  });

  it("refuses a missing file, a missing string, and the same host twice", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "tenant-files-"));
    const write = (file: string, host: string) => writeFile(path.join(root, file), `DATABASE_URL=postgresql://u:secret-word@${host}/neondb\n`);
    const read = () => readTenantUrls("dev", "DATABASE_URL", root);
    try {
      expect(read).toThrow(".dev.vars.dev doesn't exist");
      await write(".dev.vars.dev", "ep-one.aws.neon.tech");
      expect(read).toThrow(".dev.vars.enterprise-dev doesn't exist");
      await writeFile(path.join(root, ".dev.vars.enterprise-dev"), "");
      expect(read).toThrow("has no DATABASE_URL");
      await write(".dev.vars.enterprise-dev", "ep-one-pooler.aws.neon.tech"); // the same database, pooled
      expect(read).toThrow("same database host");
      expect(read).not.toThrow("secret-word");
      await write(".dev.vars.enterprise-dev", "ep-two.aws.neon.tech");
      expect(read().map((d) => d.binding)).toEqual(["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
