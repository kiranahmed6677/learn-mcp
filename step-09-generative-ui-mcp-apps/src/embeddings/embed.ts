import { env } from "cloudflare:workers";
import { BGE_M3, checkEmbeddings, MAX_TEXTS, type Embedder } from "./model.ts";
import { TEST_EMBEDDER } from "./test-embedder.ts";

/** bge-m3 through the Worker's AI binding, so the Worker holds no API token. */
export function workersAi(ai: Pick<Ai, "run">): Embedder {
  return {
    ...BGE_M3,
    async embed(texts) {
      if (texts.length === 0 || texts.length > MAX_TEXTS) throw new Error(`Embed between 1 and ${MAX_TEXTS} texts at a time, not ${texts.length}.`);
      // truncate_inputs off: a text that is too long fails instead of losing its end.
      const result = await ai.run(BGE_M3.model, { text: texts, truncate_inputs: false });
      return checkEmbeddings("data" in result ? result.data : undefined, texts.length);
    },
  };
}

/**
 * The embedder this server uses: the real model, unless EMBEDDINGS is "test".
 * Only vitest.config.ts sets that. Any other value fails, so a typing mistake
 * can't quietly pick one.
 *
 * Call embed() before forTenant, never inside it: a transaction shouldn't stay
 * open while the model answers.
 */
export function embedder(): Embedder {
  if (env.EMBEDDINGS === "test") return TEST_EMBEDDER;
  if (env.EMBEDDINGS !== undefined) throw new Error('EMBEDDINGS must be "test" or not set.');
  return workersAi(env.AI);
}
