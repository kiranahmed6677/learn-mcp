// bge-m3 over HTTP, for scripts on your computer. The Worker uses its AI binding
// instead (src/embeddings/embed.ts). Both must use the same model, because the
// numbers of two models can't be compared.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { BGE_M3, checkEmbeddings, MAX_TEXTS, type Embedder } from "../src/embeddings/model.ts";

const FILE = ".dev.vars.workers-ai";

/** Reads the token and account ID from the git-ignored file, or says what is missing. */
export function readWorkersAiLogin(root: string = path.join(import.meta.dirname, "..")): { token: string; accountId: string } {
  const file = path.join(root, FILE);
  if (!existsSync(file)) throw new Error(`${FILE} doesn't exist. Make it from ${FILE}.example.`);
  const vars = parseEnv(readFileSync(file, "utf8"));
  const token = vars.WORKERS_AI_API_TOKEN?.trim();
  const accountId = vars.WORKERS_AI_ACCOUNT_ID?.trim();
  if (!token) throw new Error(`${FILE} has no WORKERS_AI_API_TOKEN.`);
  if (!accountId || !/^[0-9a-f]{32}$/.test(accountId)) throw new Error(`${FILE}: WORKERS_AI_ACCOUNT_ID must be 32 letters and digits.`);
  return { token, accountId };
}

export function workersAiOverHttp({ token, accountId }: { token: string; accountId: string }, send: typeof fetch = fetch): Embedder {
  return {
    ...BGE_M3,
    async embed(texts) {
      const all: number[][] = [];
      for (let i = 0; i < texts.length; i += MAX_TEXTS) {
        const batch = texts.slice(i, i + MAX_TEXTS);
        const response = await send(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${BGE_M3.model}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ text: batch, truncate_inputs: false }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) throw new Error(await explain(response));
        const { result } = (await response.json()) as { result?: { data?: unknown } };
        all.push(...checkEmbeddings(result?.data, batch.length));
      }
      return all;
    },
  };
}

/** Cloudflare's status and error codes. They never repeat the token or the texts. */
async function explain(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { errors?: { code?: number }[] };
  const codes = body.errors?.map((e) => e.code).join(", ") || "none";
  const hint =
    response.status === 401 || response.status === 403
      ? " Check the token, its expiry date and the account ID. If they are right, add the permission Workers AI Edit to the token."
      : response.status === 429
        ? " The free allowance for today may be used up. It starts again at 00:00 UTC."
        : " Try again in a moment.";
  return `Workers AI answered ${response.status} (error code: ${codes}).${hint}`;
}
