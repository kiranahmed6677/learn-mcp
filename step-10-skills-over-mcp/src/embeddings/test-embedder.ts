import { DIMENSIONS, type Embedder } from "./model.ts";

// A stand-in for the real model, for tests and CI: no network, no cost, and the
// same answer every time. It is not a model. It knows the short word list below
// and nothing else, so it proves the wiring (companies, citations, the threshold)
// and says nothing about how good a real search is.

/** Words on one line mean the same thing here, so they share one place in the embedding. */
const SAME_MEANING = [
  "discount discounts off reduce reduction cheaper knock",
  "price prices list",
  "approval approve approved approves asking permission manager",
  "new first first-time",
  "customer customers buyer buyers client clients shop",
  "return returns returned send back refund refunds",
  "opened open unsealed used",
  "unopened sealed",
  "damaged broken damage faulty cracked",
  "photo photos picture pictures",
  "pay paid pays payment invoice invoices bill owe",
  "credit",
  "late overdue",
  "advance upfront deposit",
  "days day long deadline",
  "bulk large pallet pallets",
  "print prints printer printing",
  "label labels sticker stickers barcode barcodes",
  "drink drinks drinking beverage thirsty",
  "tea",
  "water",
  "rice biryani",
  "wash washing clean cleaning cleans soap",
  "clothes laundry shirts",
  "dishes plates pots pans",
  "teeth toothpaste",
  "snack noodles quick",
  "sugar sweet sweetening baking",
  "oil frying",
  "tissue toilet bathroom bathrooms",
].map((line) => line.split(" "));

const PLACE = new Map(SAME_MEANING.flatMap((words, place) => words.map((word) => [word, place] as const)));

const IGNORED = new Set(
  "a an and any are as at be by can do does for from get give has have how i if in is it its may me more most much my no not of on or our out so something some than that the their them they this to up us we what when which who will with without you your".split(" "),
);

export const TEST_EMBEDDER: Embedder = {
  model: "test-words-v1",
  threshold: 0.3,
  embed: async (texts) => texts.map(embedOne),
};

function embedOne(text: string): number[] {
  const vector = Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? []) {
    if (IGNORED.has(word)) continue;
    const place = PLACE.get(word);
    // An unknown word still counts a little, in a place made from its letters, so
    // names and codes can match themselves.
    if (place === undefined) vector[placeOf(word)]! += 0.5;
    else vector[place]! += 1;
  }
  // Nothing to go on: a place no word uses, so it matches no real passage.
  if (!vector.some((n) => n !== 0)) vector[DIMENSIONS - 1] = 1;
  return vector;
}

/** A fixed place between the word list and the last one (a small FNV-1a hash). */
function placeOf(word: string): number {
  let hash = 2166136261;
  for (const letter of word) hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619) >>> 0;
  return SAME_MEANING.length + (hash % (DIMENSIONS - 1 - SAME_MEANING.length));
}
