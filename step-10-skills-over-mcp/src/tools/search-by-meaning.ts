import type { CallToolResult, ServerContext } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { forTenant } from "../db/client";
import { embedder } from "../embeddings/embed";
import { closeEnough, OtherModelError, type Match } from "../policies/search";
import { requireTenant } from "../tenant/context";
import { databaseError, logToolError, toolError } from "./errors";

/** What both search tools do: embed the words, search the user's company, and keep only close matches. */
export async function searchByMeaning<T extends Match>(
  ctx: ServerContext,
  tool: string,
  words: string,
  nearest: (client: Client, orgId: string, embedding: number[], model: string) => Promise<T[]>,
): Promise<{ ok: true; matches: T[] } | { ok: false; error: CallToolResult }> {
  const tenant = requireTenant(ctx);
  let using, embedding: number[];
  try {
    using = embedder();
    // Before the transaction, so it doesn't stay open while the model answers.
    [embedding] = (await using.embed([words])) as [number[]];
  } catch (error) {
    logToolError(tenant, tool, error); // the error's type only, never the user's words
    return { ok: false, error: toolError("The search couldn't read the question just now, so nothing was searched. Try again in a moment. Don't answer from general knowledge instead.") };
  }
  const { model, threshold } = using;
  try {
    return { ok: true, matches: closeEnough(await forTenant(ctx, (c, orgId) => nearest(c, orgId, embedding, model)), threshold) };
  } catch (error) {
    if (error instanceof OtherModelError) {
      logToolError(tenant, tool, error);
      return { ok: false, error: toolError("This company's texts were prepared for another search model, so they can't be searched. Trying again won't help: Stockroom's operator must run `npm run embed` for this company.") };
    }
    return { ok: false, error: databaseError(tenant, tool, error, "Try again in a moment.") };
  }
}
