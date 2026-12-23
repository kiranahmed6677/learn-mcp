import { env } from "cloudflare:workers";
import { Client } from "pg";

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

/**
 * Opens one connection to the business database, runs `fn`, and always closes
 * the connection, even when `fn` throws.
 *
 * Callers pass the company from requireIdentity() into their queries as a
 * parameter ($1), never from tool input, so a query only sees its own company.
 */
export async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withConnection(env.HYPERDRIVE.connectionString, fn);
}

/** withClient for a given connection string. Tools use withClient; tests also connect as the owner. */
export async function withConnection<T>(connectionString: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS });
  // Without a listener, a connection that drops mid-request (an idle timeout,
  // a restart) is an unhandled 'error' event that crashes the request. With
  // one, it is logged and the query in flight fails with a normal error.
  // Once we close it ourselves, the Workers socket can still report "This socket
  // has been closed"; that is expected, so only errors before then are logged.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("postgres client error", error);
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

/** Runs `fn` in one transaction: everything it writes is saved, or nothing is. */
export async function inTransaction<T>(client: Client, fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const result = await fn();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // If the connection itself broke, ROLLBACK fails too, but Postgres then
    // rolls back by itself. Keep the first error: it says what went wrong.
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}
