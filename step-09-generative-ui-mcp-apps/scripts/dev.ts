// `npm run dev`: starts `wrangler dev` with each Hyperdrive binding pointed at
// its dev branch, as the connector role.
//
// Locally there is no Hyperdrive in between: Wrangler connects each binding
// straight to its database, so pooling happens only once deployed. Wrangler
// reads the strings from environment variables, which keeps the passwords out
// of wrangler.jsonc. The owner's strings are never passed on.

import { spawn } from "node:child_process";
import path from "node:path";
import { readTenantUrls } from "./tenant-databases.ts";

const root = path.join(import.meta.dirname, "..");
const env: NodeJS.ProcessEnv = { ...process.env };
try {
  for (const { binding, url } of readTenantUrls("dev", "CONNECTOR_DATABASE_URL")) {
    env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] = url;
  }
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const child = spawn(process.execPath, [wrangler, "dev", ...process.argv.slice(2)], { cwd: root, stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 1));
