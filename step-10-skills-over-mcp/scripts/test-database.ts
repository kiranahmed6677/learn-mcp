// Gives every `npm test` run two real Postgres databases of its own.
//
// Your Neon "step-10-test" branch (TEST_DATABASE_URL in .dev.vars.test) is only the
// place the databases live. Each run creates new databases there, applies the
// migrations, points the Worker under test at them, and drops them at the end.
// The Worker connects as stockroom_connector, the same weak role as in production.
// Tests hit real Postgres, not a mock, so a wrong SQL statement fails a test,
// and two runs (yours and CI's) never share data.

import { existsSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { migrateAll } from "./migrate-all.ts";

const ENV_FILE = path.join(import.meta.dirname, "..", ".dev.vars.test");

/** The test branch's connection string, from the environment (CI) or .dev.vars.test. */
export function testServerUrl(): string {
  if (!process.env.TEST_DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "The tests need a Postgres database. In the Neon project learn-mcp-2, create a branch named step-10-test from step-09-test, " +
        "then copy .dev.vars.test.example to .dev.vars.test and put that branch's connection string in it.",
    );
  }
  return url;
}

/** The test branch's stockroom_connector login, made by `npm run db:connector-password`. */
export function connectorServerUrl(): string {
  const url = process.env.CONNECTOR_DATABASE_URL;
  if (!url) throw new Error("No CONNECTOR_DATABASE_URL in .dev.vars.test. Run: npm run db:connector-password -- .dev.vars.test");
  return url;
}

/** The same server and login, pointed at another database on it. */
export function urlForDatabase(serverUrl: string, database: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function onServer<T>(serverUrl: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: serverUrl });
  client.on("error", (error) => console.error("postgres client error", error));
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Creates an empty database with a name no other run uses, and returns its URL. */
export async function createDatabase(serverUrl: string, prefix: string): Promise<{ name: string; url: string }> {
  const name = `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  // CREATE DATABASE can't take a $1 parameter, so quote the name safely instead.
  await onServer(serverUrl, (c) => c.query(`CREATE DATABASE ${c.escapeIdentifier(name)}`));
  return { name, url: urlForDatabase(serverUrl, name) };
}

export async function dropDatabase(serverUrl: string, name: string): Promise<void> {
  // FORCE closes any connection a test left open, so the drop can't hang.
  await onServer(serverUrl, (c) => c.query(`DROP DATABASE IF EXISTS ${c.escapeIdentifier(name)} WITH (FORCE)`));
}

// Vitest globalSetup: runs once in Node before any test, and its returned
// function runs once after the last test.
export default async function setup(): Promise<() => Promise<void>> {
  const serverUrl = testServerUrl();
  const connectorUrl = connectorServerUrl();
  // Two databases: the shared one, and one that plays the enterprise company's own.
  const db = await createDatabase(serverUrl, "step10_test");
  const enterprise = await createDatabase(serverUrl, "step10_enterprise_test");
  const dropBoth = async () => {
    await Promise.all([dropDatabase(serverUrl, db.name), dropDatabase(serverUrl, enterprise.name)]);
  };
  try {
    await migrateAll([{ binding: "HYPERDRIVE", url: db.url }, { binding: "HYPERDRIVE_ENTERPRISE", url: enterprise.url }], undefined, () => {});
  } catch (error) {
    await dropBoth();
    throw error;
  }
  // Wrangler reads these and connects the Worker's Hyperdrive bindings to them.
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = urlForDatabase(connectorUrl, db.name);
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = urlForDatabase(connectorUrl, enterprise.name);
  // vitest.config.ts hands these to the tests, to prepare and check data as the owner.
  process.env.STEP10_TEST_OWNER_DATABASE_URL = db.url;
  process.env.STEP10_TEST_ENTERPRISE_OWNER_DATABASE_URL = enterprise.url;
  return dropBoth;
}
