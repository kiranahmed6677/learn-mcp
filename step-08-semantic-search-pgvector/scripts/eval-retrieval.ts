// Measures search_sales_policy with the fixed questions in evals/retrieval.json,
// and fails if it got worse than evals/baseline.json.
//
//   npm run eval:retrieval             the real model, on your two dev databases
//   npm run eval:retrieval -- test     the stand-in embedder, on a throwaway database (CI)
//   npm run eval:retrieval -- codes    search by words beside search by meaning, on product codes
//
// Two numbers: how many answers had the expected rule in the top three, and how
// many off-topic questions got nothing back. Only the real run says how good the
// search is. The test run proves that the parts still work together.
//
// It uses the server's own query and threshold (src/policies/search.ts), so it
// measures what users get.

import { readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import type { Embedder } from "../src/embeddings/model.ts";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder.ts";
import { closeEnough, nearestPassages, type PassageMatch } from "../src/policies/search.ts";
import { codesIn, nearestProducts } from "../src/sales/find-products.ts";
import { DEMO_ENTERPRISE_ORG_ID, embedCompany, inCompany, POLICIES_DIR, readPolicies } from "./embed.ts";
import { migrate } from "./migrate.ts";
import { DEMO_ORG_ID } from "./seed-company.ts";
import { readTenantUrls } from "./tenant-databases.ts";
import { connectorServerUrl, createDatabase, dropDatabase, testServerUrl, urlForDatabase } from "./test-database.ts";
import { readWorkersAiLogin, workersAiOverHttp } from "./workers-ai.ts";

const EVALS_DIR = path.join(import.meta.dirname, "..", "evals");
const readJson = <T>(file: string) => JSON.parse(readFileSync(path.join(EVALS_DIR, file), "utf8")) as T;

export type Company = "shared" | "enterprise";
const ORG_IDS: Record<Company, string> = { shared: DEMO_ORG_ID, enterprise: DEMO_ENTERPRISE_ORG_ID };

export interface Question {
  company: Company;
  question: string;
  expect: { document: string; line: number } | "abstain";
  /** Part of the expected line, so a rule that moved is noticed. */
  says?: string;
}
export const readQuestions = () => readJson<{ questions: Question[] }>("retrieval.json").questions;

export interface Score {
  foundInTopThree: number;
  abstained: number;
}
export const readBaseline = () => readJson<Record<"real" | "test", Score>>("baseline.json");

/** A question with its three nearest rules, before the threshold. */
export interface Result {
  question: Question;
  nearest: PassageMatch[];
}

const isExpected = ({ expect }: Question, p: PassageMatch) => expect !== "abstain" && p.document === expect.document && p.line === expect.line;

export function passed({ question, nearest }: Result, threshold: number): boolean {
  const returned = closeEnough(nearest, threshold);
  return question.expect === "abstain" ? returned.length === 0 : returned.some((p) => isExpected(question, p));
}

export function score(results: Result[], threshold: number): Score {
  const count = (abstain: boolean) => results.filter((r) => (r.question.expect === "abstain") === abstain && passed(r, threshold)).length;
  return { foundInTopThree: count(false), abstained: count(true) };
}

/** What got worse than the baseline, in words. Empty if nothing did. */
export function drops(now: Score, baseline: Score): string[] {
  return (["foundInTopThree", "abstained"] as const).filter((k) => now[k] < baseline[k]).map((k) => `${k} fell from ${baseline[k]} to ${now[k]}`);
}

/** Asks every question as its own company. */
async function ask(urls: Record<Company, string>, questions: Question[], embedder: Embedder): Promise<Result[]> {
  const embeddings = await embedder.embed(questions.map((q) => q.question));
  const results: Result[] = [];
  for (const company of ["shared", "enterprise"] as const) {
    await connected(urls[company], (client) =>
      inCompany(client, ORG_IDS[company], async () => {
        await checkLoaded(client, company);
        for (const [i, question] of questions.entries()) {
          if (question.company === company) results.push({ question, nearest: await nearestPassages(client, ORG_IDS[company], embeddings[i]!, embedder.model) });
        }
      }),
    );
  }
  return results;
}

/** Old rules in the database would make the score about something else than the files. */
async function checkLoaded(client: pg.Client, company: Company): Promise<void> {
  const { rows } = await client.query<{ rule: string }>(
    "SELECT document_id || ':' || line || ':' || content AS rule FROM sales.policy_passages WHERE org_id = $1",
    [ORG_IDS[company]],
  );
  const files = readPolicies(path.join(POLICIES_DIR, company)).flatMap(({ documentId, policy }) => policy.rules.map((r) => `${documentId}:${r.line}:${r.content}`));
  if (JSON.stringify(rows.map((r) => r.rule).sort()) !== JSON.stringify(files.sort())) {
    throw new Error(`The ${company} demo company's rules in the database differ from policies/${company}. Run: npm run embed -- dev`);
  }
}

async function connected<T>(connectionString: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("postgres client error", (error as { code?: string }).code ?? error.name));
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The dev databases, as the Worker's own weak role. */
function devUrls(): Record<Company, string> {
  const urls = Object.fromEntries(readTenantUrls("dev", "CONNECTOR_DATABASE_URL").map(({ binding, url }) => [binding, url]));
  return { shared: urls.HYPERDRIVE!, enterprise: urls.HYPERDRIVE_ENTERPRISE! };
}

/** Runs fn on a new database that holds both demo companies, and drops it afterwards. */
async function onThrowawayDatabase<T>(embedder: Embedder, fn: (urls: Record<Company, string>) => Promise<T>): Promise<T> {
  const serverUrl = testServerUrl();
  const db = await createDatabase(serverUrl, "step08_eval");
  try {
    await migrate(db.url, undefined, () => {});
    const url = urlForDatabase(connectorServerUrl(), db.name);
    for (const company of ["shared", "enterprise"] as const) await embedCompany(url, ORG_IDS[company], readPolicies(path.join(POLICIES_DIR, company)), embedder);
    return await fn({ shared: url, enterprise: url });
  } finally {
    await dropDatabase(serverUrl, db.name);
  }
}

function report(results: Result[], threshold: number): void {
  for (const r of results) {
    const { question, nearest } = r;
    console.log(`${passed(r, threshold) ? "pass" : "FAIL"}  [${question.company}] ${question.question}`);
    const rank = nearest.findIndex((p) => isExpected(question, p));
    const top = nearest[0];
    if (question.expect === "abstain") console.log(`      should abstain; the nearest rule is ${top?.similarity.toFixed(3)} (${top?.document}, line ${top?.line})`);
    else if (rank >= 0) console.log(`      expected rule is number ${rank + 1}, similarity ${nearest[rank]!.similarity.toFixed(3)}`);
    else console.log(`      expected ${question.expect.document}, line ${question.expect.line}, isn't in the top three; the nearest is ${top?.document}, line ${top?.line} (${top?.similarity.toFixed(3)})`);
  }
  const answerable = results.filter((r) => r.question.expect !== "abstain").length;
  console.log("\nthreshold  found in top three  abstained  rules returned");
  for (const t of [...new Set([0.3, 0.4, 0.45, 0.5, 0.525, 0.55, 0.575, 0.6, 0.65, 0.7, threshold])].sort()) {
    const s = score(results, t);
    const returned = results.reduce((n, r) => n + closeEnough(r.nearest, t).length, 0);
    console.log(`${t.toFixed(3)}${t === threshold ? " *" : "  "}   ${s.foundInTopThree} of ${answerable}`.padEnd(32) + `${s.abstained} of ${results.length - answerable}`.padEnd(11) + returned);
  }
  console.log("* the threshold the server uses\n");
}

/** Search by words: any word of the question, ranked by Postgres full-text search. */
async function productsByWords(client: pg.Client, orgId: string, question: string): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT p.name
     FROM sales.products p
     CROSS JOIN (SELECT replace(plainto_tsquery('english', $2)::text, '&', '|')::tsquery AS words) q
     WHERE p.org_id = $1 AND to_tsvector('english', p.name || ' ' || coalesce(p.description, '')) @@ words
     ORDER BY ts_rank(to_tsvector('english', p.name || ' ' || coalesce(p.description, '')), words) DESC, p.name
     LIMIT 5`,
    [orgId, question],
  );
  return rows.map((r) => r.name);
}

async function compareCodes(embedder: Embedder): Promise<void> {
  const { questions } = readJson<{ questions: { question: string; expect: string }[] }>("product-codes.json");
  const embeddings = await embedder.embed(questions.map((q) => q.question));
  const place = (names: string[], name: string) => (names.includes(name) ? `number ${names.indexOf(name) + 1} of ${names.length}` : `not found (${names.length} returned)`);
  await connected(devUrls().shared, (client) =>
    inCompany(client, DEMO_ORG_ID, async () => {
      for (const [i, { question, expect }] of questions.entries()) {
        const nearest = await nearestProducts(client, DEMO_ORG_ID, embeddings[i]!, embedder.model);
        const similarities = nearest.slice(0, 3).map((p) => `${p.name} ${p.similarity.toFixed(3)}`).join(", ");
        console.log(`${question}   expected: ${expect}`);
        console.log(`  by meaning: ${place(closeEnough(nearest, embedder.threshold).map((p) => p.name), expect)}   (before the threshold: ${similarities})`);
        const both = closeEnough(await nearestProducts(client, DEMO_ORG_ID, embeddings[i]!, embedder.model, codesIn(question)), embedder.threshold);
        console.log(`  by words:   ${place(await productsByWords(client, DEMO_ORG_ID, question), expect)}`);
        console.log(`  find_products (meaning, and exact codes): ${place(both.map((p) => p.name), expect)}`);
      }
    }),
  );
}

if (import.meta.main) {
  try {
    const mode = process.argv[2] ?? "real";
    if (!["real", "test", "codes"].includes(mode) || process.argv.length > 3) throw new Error("Usage: npm run eval:retrieval [-- test|codes]");
    const embedder = mode === "test" ? TEST_EMBEDDER : workersAiOverHttp(readWorkersAiLogin());
    if (mode === "codes") await compareCodes(embedder);
    else {
      const questions = readQuestions();
      const results = mode === "test" ? await onThrowawayDatabase(embedder, (urls) => ask(urls, questions, embedder)) : await ask(devUrls(), questions, embedder);
      console.log(`${embedder.model}\n`);
      report(results, embedder.threshold);
      const worse = drops(score(results, embedder.threshold), readBaseline()[mode as "real" | "test"]);
      if (worse.length > 0) throw new Error(`Worse than evals/baseline.json: ${worse.join("; ")}.`);
      console.log("Not worse than evals/baseline.json.");
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
