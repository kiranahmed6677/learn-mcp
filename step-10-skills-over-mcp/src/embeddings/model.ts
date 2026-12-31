// What every embedding must look like, for the Worker, the scripts and the tests.
//
// Node runs the scripts directly, so files they share with the Worker import
// each other with the .ts ending, and import nothing from Cloudflare.

/** The length of the vector columns (db/migrations/0010). */
export const DIMENSIONS = 1024;

/** Turns texts into embeddings. Questions and passages must use the same one. */
export interface Embedder {
  /** Saved beside every embedding, so a search never compares two models. */
  model: string;
  /** The lowest similarity a search accepts. Each model needs its own. */
  threshold: number;
  /** One embedding per text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * BAAI's bge-m3 on Cloudflare Workers AI. The threshold comes from npm run
 * eval:retrieval: 0.5 finds 9 of 10 answers and abstains on 1 of 2 off-topic
 * questions. Abstaining on both takes about 0.555, which loses an answer the
 * policies do have (damaged goods, 0.511). Twelve questions are few, so measure
 * again when the policies grow.
 */
export const BGE_M3 = { model: "@cf/baai/bge-m3", threshold: 0.5 } as const;

/** How many texts bge-m3 takes in one call. */
export const MAX_TEXTS = 100;

/**
 * Fails loudly unless there is one embedding per text, each with exactly 1,024
 * real numbers. A missing or short one would otherwise be saved beside the wrong
 * rule, or fail much later with a confusing error.
 */
export function checkEmbeddings(vectors: unknown, count: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== count) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} embeddings for ${count} text(s).`);
  }
  for (const vector of vectors as unknown[]) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(`An embedding has ${Array.isArray(vector) ? vector.length : "no"} numbers. It must have ${DIMENSIONS}.`);
    }
    if (!vector.every((n) => Number.isFinite(n))) throw new Error("An embedding holds something that isn't a number.");
    // All zeros point nowhere, so there is no distance to compare.
    if (vector.every((n) => n === 0)) throw new Error("An embedding is all zeros.");
  }
  return vectors as number[][];
}

/** An embedding as pgvector reads it: "[0.12,-0.03,...]", used as $1::vector. */
export function toVector(embedding: number[]): string {
  return JSON.stringify(embedding);
}
