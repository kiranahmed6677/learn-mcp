// `npm run dev`: starts `wrangler dev` with the HYPERDRIVE binding pointed at
// your step-07-dev branch, as the connector role.
//
// Locally there is no Hyperdrive in between: Wrangler connects the binding
// straight to this database, so pooling happens only once deployed. Wrangler
// reads the string from an environment variable, which keeps the password out
// of wrangler.jsonc. The owner's string is never passed on.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const root = path.join(import.meta.dirname, "..");
const file = path.join(root, ".dev.vars.dev");
const url = existsSync(file) ? parseEnv(readFileSync(file, "utf8")).CONNECTOR_DATABASE_URL : undefined;
if (!url) {
  console.error("No CONNECTOR_DATABASE_URL in .dev.vars.dev. Run: npm run db:connector-password -- .dev.vars.dev");
  process.exit(1);
}

const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const child = spawn(process.execPath, [wrangler, "dev", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: url },
});
child.on("exit", (code) => process.exit(code ?? 1));
