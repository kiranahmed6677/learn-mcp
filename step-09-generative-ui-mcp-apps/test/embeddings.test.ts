import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { embedder, workersAi } from "../src/embeddings/embed";
import { BGE_M3, checkEmbeddings, DIMENSIONS } from "../src/embeddings/model";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder";
import { LIMITS, parsePolicy } from "../src/policies/parse";

const full = (value: number) => Array<number>(DIMENSIONS).fill(value);

describe("checking embeddings", () => {
  it("accepts one embedding of 1,024 numbers per text", () => {
    expect(checkEmbeddings([full(1), full(2)], 2)).toHaveLength(2);
  });

  it.each([
    ["nothing", undefined, "no embeddings"],
    ["too few", [full(1)], "1 embeddings for 2"],
    ["a short one", [full(1), full(1).slice(1)], "has 1023 numbers"],
    ["a long one", [full(1), [...full(1), 1]], "has 1025 numbers"],
    ["a hole", [full(1), [...full(1).slice(1), null]], "isn't a number"],
    ["NaN", [full(1), [...full(1).slice(1), Number.NaN]], "isn't a number"],
    ["all zeros", [full(1), full(0)], "all zeros"],
  ])("refuses %s", (_what, vectors, message) => {
    expect(() => checkEmbeddings(vectors, 2)).toThrow(message);
  });
});

describe("the Worker's embedder", () => {
  const settings = env as { EMBEDDINGS?: string };
  afterEach(() => {
    settings.EMBEDDINGS = "test";
  });

  it("is the stand-in in tests, the real model by default, and never a guess", () => {
    expect(embedder()).toBe(TEST_EMBEDDER);
    settings.EMBEDDINGS = "tset";
    expect(() => embedder()).toThrow('must be "test" or not set');
    delete settings.EMBEDDINGS;
    expect(embedder().model).toBe(BGE_M3.model);
  });

  it("asks bge-m3 through the binding and checks the answer", async () => {
    const calls: unknown[][] = [];
    const ai = (data: unknown) => ({ run: async (...args: unknown[]) => (calls.push(args), { data }) }) as unknown as Ai;
    expect(await workersAi(ai([full(1)])).embed(["a rule"])).toEqual([full(1)]);
    expect(calls).toEqual([["@cf/baai/bge-m3", { text: ["a rule"], truncate_inputs: false }]]);
    await expect(workersAi(ai([[1, 2, 3]])).embed(["a rule"])).rejects.toThrow("has 3 numbers");
    await expect(workersAi(ai([])).embed([])).rejects.toThrow("between 1 and 100");
    await expect(workersAi(ai([])).embed(Array<string>(101).fill("x"))).rejects.toThrow("between 1 and 100");
  });
});

describe("the stand-in embedder", () => {
  const similarity = async (a: string, b: string) => {
    const [x, y] = (await TEST_EMBEDDER.embed([a, b])) as [number[], number[]];
    const dot = (p: number[], q: number[]) => p.reduce((sum, n, i) => sum + n * q[i]!, 0);
    return dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));
  };

  it("gives the same valid embedding every time, also for an empty text", async () => {
    const texts = ["Give a discount", "", "the of and", "日本語"];
    const first = await TEST_EMBEDDER.embed(texts);
    expect(checkEmbeddings(first, texts.length)).toEqual(await TEST_EMBEDDER.embed(texts));
  });

  it("puts words of the same meaning close and other words far apart", async () => {
    expect(await similarity("print stickers", "printer for labels")).toBeCloseTo(1);
    expect(await similarity("print stickers", "washing clothes")).toBeLessThan(TEST_EMBEDDER.threshold);
    expect(await similarity("", "washing clothes")).toBe(0);
  });
});

describe("splitting a policy into rules", () => {
  it("gives one passage per rule, with the line it is on", () => {
    expect(parsePolicy("\uFEFF# Returns\r\n\r\n1. First rule.\r\n## Damaged\r\n2) Second rule.  \r\n")).toEqual({
      title: "Returns",
      rules: [{ line: 3, content: "First rule." }, { line: 5, content: "Second rule." }],
    });
  });

  it.each([
    ["no title", "1. A rule.", "Line 1 must be the title"],
    ["an empty document", "", "Line 1 must be the title"],
    ["no rules", "# Returns\n\n## Damaged", "has no rules"],
    ["text that isn't a rule", "# Returns\n1. A rule\nthat goes on.\n- A dash.", "line 3, 4"],
    ["too many rules", `# R\n${"1. x\n".repeat(LIMITS.rules + 1)}`, "101 rules. The limit is 100"],
    ["a rule that is too long", `# R\n1. ${"x".repeat(1001)}`, "line 2 has 1001 characters"],
    ["a document that is too long", `# R\n${" ".repeat(LIMITS.characters)}`, "The limit is 20000"],
    ["a zero byte", "# R\n1. a\0b", "zero byte"],
  ])("refuses %s, and says why", (_what, text, message) => {
    expect(() => parsePolicy(text)).toThrow(message);
  });
});
