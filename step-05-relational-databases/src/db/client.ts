import { env } from "cloudflare:workers";
import { Client } from "pg";

// Why pg (node-postgres): it is the driver Neon recommends with Hyperdrive,
// which step 6 puts in front of Neon, so this file barely changes then. It
// speaks ordinary Postgres over TCP and gives us real transactions.
//
// Why a new Client per call and no pool: a Worker must not keep a connection
// (or any state) in memory between requests (book lesson 17.4). Hyperdrive
// pools connections for us from step 6.

/**
 * Opens one connection to the business database, runs `fn`, and always closes
 * the connection, even when `fn` throws.
 *
 * Callers pass the company from requireIdentity() into their queries as a
 * parameter ($1), never from tool input, so a query only sees its own company.
 */
export async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  // Without a listener, a connection Neon drops mid-request (an idle timeout,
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
