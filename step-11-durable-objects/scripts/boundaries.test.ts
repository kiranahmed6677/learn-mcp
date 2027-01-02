import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Reads the source code itself: who may know about tiers and databases.

const src = path.join(import.meta.dirname, "..", "src");
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
  .map((f) => ({ name: f.replaceAll("\\", "/"), text: readFileSync(path.join(src, f), "utf8") }));

describe("the tenant router's boundaries", () => {
  it("no tool, skill, playbook or sales query knows the tier or the database", () => {
    const toolCode = files.filter((f) => /^(tools|skills|playbook|sales)\//.test(f.name));
    expect(toolCode.length).toBeGreaterThan(5);
    const breaches = toolCode.filter((f) => /\btier\b|\bbinding\b|enterprise|connectionString|withConnection|tenant\/router/i.test(f.text) || /HYPERDRIVE/.test(f.text));
    expect(breaches.map((f) => f.name)).toEqual([]);
  });

  it("only the router reads the Hyperdrive bindings, and only forTenant uses the router", () => {
    expect(files.filter((f) => /env\w*\.HYPERDRIVE/.test(f.text)).map((f) => f.name)).toEqual(["tenant/router.ts"]);
    expect(files.filter((f) => /from ".*\/router"/.test(f.text)).map((f) => f.name)).toEqual(["db/client.ts"]);
  });

  it("only userState reaches a user's Durable Object, so its name always comes from the token", () => {
    expect(files.filter((f) => /USER_STATE/.test(f.text)).map((f) => f.name)).toEqual(["tenant/user-state.ts"]);
  });
});
