import type { ServerContext } from "@modelcontextprotocol/server";
import { Client } from "pg";
import { requireTenant } from "../tenant/context";
import { tenantDatabase } from "../tenant/router";

// The Worker reaches Neon only through Hyperdrive, as stockroom_connector: a
// role that can read and write business rows but can't change the schema
// (db/migrations/0006). The owner's connection string is never given to the Worker.
//
// Why pg (node-postgres): it is the driver Cloudflare and Neon recommend with
// Hyperdrive, and it gives us real transactions.
//
// Why a new Client per call and no pool here: a Worker must not keep a
// connection (or any state) in memory between requests (book lesson 17.4). It
// is cheap, because this Client only connects to Hyperdrive nearby, and
// Hyperdrive keeps the slow connections to Neon open and lends them out.

/** How long to wait for a connection. A sleeping Neon branch needs a moment to wake. */
const CONNECT_TIMEOUT_MS = 5_000;
/** How long one query may run before Postgres stops it. */
const QUERY_TIMEOUT_MS = 5_000;

/**
 * The only way tools reach the business database. Runs `fn` in one transaction
 * for the signed-in user's company, and saves everything it wrote or nothing.
 *
 * The company comes from the verified token and is set for this transaction
 * only (the `true` below). Hyperdrive lends the same connection to many
 * requests, so a setting that outlived its transaction could give the next
 * request the wrong company (book lesson 19.9).
 *
 * Row-level security (db/migrations/0008) then hides every other company's
 * rows. Queries still filter on `orgId` themselves: two guards, so one mistake
 * in either place doesn't show a company somebody else's rows.
 *
 * The vector index holds every company's passages, and Postgres drops the others'
 * after the index has found them. hnsw.iterative_scan makes it keep looking, so a
 * small company still gets all its results (db/migrations/0011).
 *
 * Transactions are read-only unless a tool says `{ write: true }`.
 */
export async function forTenant<T>(
  ctx: ServerContext,
  fn: (client: Client, orgId: string) => Promise<T>,
  { write = false }: { write?: boolean } = {},
): Promise<T> {
  const { orgId } = requireTenant(ctx);
  // The router picks the shared or the company's own database. Everything below
  // is the same for both, so a dedicated database has the same guards.
  const database = tenantDatabase(ctx);
  return withConnection(database.connectionString, async (client) => {
    await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
    try {
      await client.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true), set_config('hnsw.iterative_scan', 'strict_order', true)",
        [orgId, String(QUERY_TIMEOUT_MS)],
      );
      const result = await fn(client, orgId);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      // If the connection itself broke, ROLLBACK fails too, but Postgres then
      // rolls back by itself. Keep the first error: it says what went wrong.
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  }, database.name);
}

/**
 * Opens one connection, runs `fn`, and always closes the connection, even when
 * `fn` throws. Not for tools: it sets no company, so row-level security shows
 * them nothing. It is exported for the tests, which also connect as the owner.
 */
export async function withConnection<T>(
  connectionString: string,
  fn: (client: Client) => Promise<T>,
  name = "unnamed", // which database, for the log: never the connection string
): Promise<T> {
  const client = new Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  // Without a listener, a connection that drops mid-request (an idle timeout,
  // a restart) is an unhandled 'error' event that crashes the request. With
  // one, it is logged and the query in flight fails with a normal error.
  // Once we close it ourselves, the Workers socket can still report "This socket
  // has been closed"; that is expected, so only errors before then are logged.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("postgres connection failed", name, errorCode(error));
  });
  try {
    // Inside try, so a connection that fails halfway (a timeout) is closed too.
    await client.connect();
    return await fn(client);
  } finally {
    closing = true;
    await client.end();
  }
}

/**
 * What we may log about a database error: Postgres's five-character code (such
 * as 23505, a duplicate key) or the error's type. Never the message or detail,
 * which can quote a row, the SQL or the host.
 */
export function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.name : "unknown";
}
