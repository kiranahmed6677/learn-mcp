import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.ts";
import { createDatabase, dropDatabase, testServerUrl } from "./test-database.ts";

// The runner gets its own database and its own migration folder, so these
// tests can break things on purpose without touching the run's main database.
const serverUrl = testServerUrl();
let db: { name: string; url: string };
let dir: string;

beforeAll(async () => {
  db = await createDatabase(serverUrl, "step06_runner_test");
  dir = await mkdtemp(path.join(tmpdir(), "migrations-"));
  await writeFile(path.join(dir, "0001_one.sql"), "CREATE TABLE one (id int PRIMARY KEY);");
  await writeFile(path.join(dir, "0002_two.sql"), "CREATE TABLE two (id int PRIMARY KEY);");
});

afterAll(async () => {
  await dropDatabase(serverUrl, db.name);
  await rm(dir, { recursive: true, force: true });
});

const quiet = () => {};

describe("migration runner", () => {
  it("applies files in number order, then applies nothing on a second run", async () => {
    expect(await migrate(db.url, dir, quiet)).toEqual(["0001_one.sql", "0002_two.sql"]);
    expect(await migrate(db.url, dir, quiet)).toEqual([]);
  });

  it("rolls back a failing file completely and doesn't record it", async () => {
    // The first statement works, the second fails: neither may stay.
    await writeFile(path.join(dir, "0003_bad.sql"), "CREATE TABLE three (id int); SELECT * FROM no_such_table;");
    await expect(migrate(db.url, dir, quiet)).rejects.toThrow("0003_bad.sql failed and was rolled back");
    await rm(path.join(dir, "0003_bad.sql"));
    expect(await migrate(db.url, dir, quiet)).toEqual([]); // so table "three" was never created
  });

  it("refuses a file that was changed after it was applied", async () => {
    await writeFile(path.join(dir, "0001_one.sql"), "CREATE TABLE one (id bigint PRIMARY KEY);");
    await expect(migrate(db.url, dir, quiet)).rejects.toThrow("0001_one.sql was changed after it was applied");
  });

  it("refuses a badly named file before connecting", async () => {
    await writeFile(path.join(dir, "7_oops.sql"), "SELECT 1;");
    await expect(migrate(db.url, dir, quiet)).rejects.toThrow("7_oops.sql: name migration files like");
    await rm(path.join(dir, "7_oops.sql"));
  });
});
