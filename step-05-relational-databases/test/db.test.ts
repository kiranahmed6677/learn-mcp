import { describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";

// These run inside the Workers runtime, so they prove pg can reach Postgres
// from a Worker, and that the run's own database was migrated.
describe("the Worker's database connection", () => {
  it("connects to this run's own test database", async () => {
    const { rows } = await withClient((c) => c.query<{ db: string }>("SELECT current_database() AS db"));
    expect(rows[0]?.db).toMatch(/^step05_test_/);
  });

  it("sees the schemas the migrations created", async () => {
    const { rows } = await withClient((c) =>
      c.query<{ name: string }>(
        "SELECT schema_name AS name FROM information_schema.schemata WHERE schema_name = ANY($1) ORDER BY 1",
        [["sales", "staging"]],
      ),
    );
    expect(rows.map((r) => r.name)).toEqual(["sales", "staging"]);
  });

  it("closes the connection even when a query fails", async () => {
    await expect(withClient((c) => c.query("SELECT * FROM no_such_table"))).rejects.toThrow("no_such_table");
    // A failed call must not leave the next one broken.
    const { rows } = await withClient((c) => c.query<{ ok: number }>("SELECT 1 AS ok"));
    expect(rows[0]?.ok).toBe(1);
  });
});
