import { describe, expect, it } from "vitest";
import { connectorUrl, newPassword, setEnvLine } from "./set-connector-password.ts";

describe("set-connector-password", () => {
  it("makes long, different passwords that need no escaping in a URL or a shell", () => {
    const passwords = Array.from({ length: 50 }, newPassword);
    expect(new Set(passwords).size).toBe(50);
    for (const p of passwords) expect(p).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("swaps only the login in the connection string", () => {
    expect(connectorUrl("postgresql://owner:old@db.example/neondb?sslmode=verify-full", "new_Pass-1")).toBe(
      "postgresql://stockroom_connector:new_Pass-1@db.example/neondb?sslmode=verify-full",
    );
  });

  it("adds the line once and replaces it the next time, leaving the rest alone", () => {
    const first = setEnvLine("# note\nDATABASE_URL=owner\n", "CONNECTOR_DATABASE_URL", "one");
    const second = setEnvLine(first, "CONNECTOR_DATABASE_URL", "two");
    expect(first).toContain("DATABASE_URL=owner\n");
    expect(second).toBe(first.replace("CONNECTOR_DATABASE_URL=one", "CONNECTOR_DATABASE_URL=two"));
    expect(second.match(/^CONNECTOR_DATABASE_URL=/gm)).toHaveLength(1);
    // The owner's own line must not be mistaken for the connector's.
    expect(second).toMatch(/^DATABASE_URL=owner$/m);
  });
});
