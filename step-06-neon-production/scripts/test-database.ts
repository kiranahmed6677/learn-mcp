// Gives every `npm test` run a real Postgres database of its own.
//
// Your Neon "step-06-test" branch (TEST_DATABASE_URL in .dev.vars.test) is only the
// place the databases live. Each run creates a new database there, applies the
// migrations, hands its URL to the Worker under test, and drops it at the end.
// Tests hit real Postgres, not a mock, so a wrong SQL statement fails a test,
// and two runs (yours and CI's) never share data.

import { existsSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { migrate } from "./migrate.ts";

const ENV_FILE = path.join(import.meta.dirname, "..", ".dev.vars.test");

/** The test branch's connection string, from the environment (CI) or .dev.vars.test. */
export function testServerUrl(): string {
  if (!process.env.TEST_DATABASE_URL && existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "The tests need a Postgres database. In the Neon console, create a branch named step-06-test from step-06, " +
        "then copy .dev.vars.test.example to .dev.vars.test and put that branch's connection string in it.",
    );
  }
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
  const db = await createDatabase(serverUrl, "step06_test");
  try {
    await migrate(db.url, undefined, () => {});
  } catch (error) {
    await dropDatabase(serverUrl, db.name);
    throw error;
  }
  // vitest.config.ts reads this and passes it to the Worker as DATABASE_URL.
  process.env.STEP06_TEST_DATABASE_URL = db.url;
  return () => dropDatabase(serverUrl, db.name);
}
