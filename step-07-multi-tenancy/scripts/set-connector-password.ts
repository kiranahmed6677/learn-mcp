// Gives stockroom_connector (migration 0006) a new random password on one Neon
// branch, and saves its connection string in that branch's git-ignored file.
//
//   npm run db:connector-password -- .dev.vars.dev
//
// The file must already hold the branch's owner string (DATABASE_URL, or
// TEST_DATABASE_URL for the test branch). This adds CONNECTOR_DATABASE_URL.
// The password is never printed.
//
// Running it again replaces the password. For a branch behind Hyperdrive, the
// Hyperdrive config then needs the new one too, or the Worker can't log in.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import pg from "pg";

export const CONNECTOR_ROLE = "stockroom_connector";
const KEY = "CONNECTOR_DATABASE_URL";

/** 256 random bits, in characters that are safe in a URL and in a shell. */
export function newPassword(): string {
  // Neon refuses passwords it finds too simple, so retry the rare one that
  // lacks a kind of character or repeats one three times in a row.
  for (;;) {
    const password = randomBytes(32).toString("base64url");
    const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[-_]/];
    if (kinds.every((kind) => kind.test(password)) && !/(.)\1\1/.test(password)) return password;
  }
}

/** The owner's connection string with the connector's login instead. */
export function connectorUrl(ownerUrl: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = CONNECTOR_ROLE;
  url.password = password;
  return url.toString();
}

/** Sets KEY=value in the text of an env file, replacing an earlier value. */
export function setEnvLine(text: string, key: string, value: string): string {
  const line = `${key}=${value}`;
  const existing = new RegExp(`^${key}=.*$`, "m");
  if (existing.test(text)) return text.replace(existing, () => line);
  return `${text.replace(/\s*$/, "")}\n\n# Written by \`npm run db:connector-password\`: the role the Worker connects as.\n${line}\n`;
}

async function run<T>(connectionString: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 20_000 });
  client.on("error", () => {});
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

if (import.meta.main) {
  const file = process.argv[2] ?? "";
  // Only files the root .gitignore hides, so a password can't land in git.
  if (!/^\.dev\.vars\.[a-z0-9-]+$/.test(file) || file.endsWith("example")) {
    console.error("Usage: npm run db:connector-password -- .dev.vars.dev   (or .dev.vars.test, .dev.vars.step07, .dev.vars.enterprise-dev, .dev.vars.enterprise)");
    process.exit(1);
  }
  const filePath = path.join(import.meta.dirname, "..", file);
  if (!existsSync(filePath)) {
    console.error(`${file} doesn't exist in this step's folder.`);
    process.exit(1);
  }
  const text = readFileSync(filePath, "utf8");
  const vars = parseEnv(text);
  const ownerUrl = vars.DATABASE_URL ?? vars.TEST_DATABASE_URL;
  if (!ownerUrl) {
    console.error(`${file} has no DATABASE_URL (the branch's owner connection string).`);
    process.exit(1);
  }

  try {
    const url = connectorUrl(ownerUrl, newPassword());
    // ALTER ROLE can't take a $1 parameter, so quote the password safely instead.
    await run(ownerUrl, (c) =>
      c.query(`ALTER ROLE ${CONNECTOR_ROLE} WITH LOGIN PASSWORD ${c.escapeLiteral(new URL(url).password)}`),
    );
    // Saved before the check below, so a password that is set is never lost.
    writeFileSync(filePath, setEnvLine(text, KEY, url));
    const { rows } = await run(url, (c) => c.query<{ me: string }>("SELECT current_user AS me"));
    if (rows[0]?.me !== CONNECTOR_ROLE) throw new Error("logged in as another role");
    console.log(`done: ${CONNECTOR_ROLE} can log in, and ${file} has its connection string`);
  } catch (error) {
    // Only the code: the full error could repeat part of the statement.
    const code = (error as { code?: string }).code ?? "unknown";
    console.error(
      code === "42704"
        ? `${CONNECTOR_ROLE} doesn't exist on this branch yet. Run the migrations on it first.`
        : `Failed (code ${code}). Nothing secret was printed. Check the connection string in ${file} and try again.`,
    );
    process.exit(1);
  }
}
