import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PassageMatch } from "../src/policies/search.ts";
import { POLICIES_DIR } from "./embed.ts";
import { drops, passed, readBaseline, readQuestions, score, type Question } from "./eval-retrieval.ts";

// The scoring, without a database. The measurement itself is npm run eval:retrieval.

const rule = (line: number, similarity: number, document = "returns.md"): PassageMatch => ({ document, title: "", line, text: "", similarity });
const answerable: Question = { company: "shared", question: "?", expect: { document: "returns.md", line: 4 } };
const offTopic: Question = { company: "shared", question: "?", expect: "abstain" };

describe("the question set", () => {
  it("has six questions per company, one of them off-topic, and every citation is right", () => {
    const questions = readQuestions();
    for (const company of ["shared", "enterprise"]) {
      const own = questions.filter((q) => q.company === company);
      expect(own).toHaveLength(6);
      expect(own.filter((q) => q.expect === "abstain")).toHaveLength(1);
    }
    for (const { company, question, expect: cited, says } of questions) {
      if (cited === "abstain") continue;
      const line = readFileSync(path.join(POLICIES_DIR, company, cited.document), "utf8").split(/\r?\n/)[cited.line - 1];
      expect(says, question).toBeTruthy();
      expect(line, question).toContain(says);
    }
  });
});

describe("scoring", () => {
  it("passes an answer only if the expected document and line come back above the threshold", () => {
    expect(passed({ question: answerable, nearest: [rule(3, 0.9), rule(4, 0.6)] }, 0.5)).toBe(true);
    expect(passed({ question: answerable, nearest: [rule(3, 0.9), rule(4, 0.4)] }, 0.5)).toBe(false);
    expect(passed({ question: answerable, nearest: [rule(3, 0.9), rule(4, 0.9, "discounts.md")] }, 0.5)).toBe(false);
    expect(passed({ question: answerable, nearest: [] }, 0.5)).toBe(false);
  });

  it("passes an off-topic question only if nothing comes back", () => {
    expect(passed({ question: offTopic, nearest: [rule(3, 0.4)] }, 0.5)).toBe(true);
    expect(passed({ question: offTopic, nearest: [rule(3, 0.5)] }, 0.5)).toBe(false);
  });

  it("counts the two kinds apart, so a loss in one can't hide behind a gain in the other", () => {
    const results = [
      { question: answerable, nearest: [rule(4, 0.45)] },
      { question: offTopic, nearest: [rule(3, 0.42)] },
    ];
    expect(score(results, 0.4)).toEqual({ foundInTopThree: 1, abstained: 0 });
    expect(score(results, 0.5)).toEqual({ foundInTopThree: 0, abstained: 1 });
    expect(drops(score(results, 0.5), score(results, 0.4))).toEqual(["foundInTopThree fell from 1 to 0"]);
    expect(drops(score(results, 0.4), score(results, 0.5))).toEqual(["abstained fell from 1 to 0"]);
    expect(drops({ foundInTopThree: 2, abstained: 1 }, { foundInTopThree: 1, abstained: 1 })).toEqual([]);
  });

  it("has a baseline above zero, or the check could never fail", () => {
    for (const saved of Object.values(readBaseline())) {
      expect(saved.foundInTopThree).toBeGreaterThan(0);
      expect(saved.abstained).toBeGreaterThan(0);
    }
  });
});
