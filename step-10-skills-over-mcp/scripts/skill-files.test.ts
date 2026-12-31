import { skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Checks the skills we write by hand, as files: src/skills/v1/<name>/.

const src = path.join(import.meta.dirname, "..", "src");
const root = path.join(src, "skills", "v1");
const filesIn = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => path.join(f.parentPath, f.name))
      .map((file) => [path.relative(dir, file).replaceAll("\\", "/"), readFileSync(file, "utf8")]),
  );

/** Every tool the server registers, read from the source: registerTool("name", registerAppTool(server, "name" or const TOOL = "name". */
const toolSource = Object.values(filesIn(path.join(src, "tools"))).join("\n");
const TOOLS = new Set([...toolSource.matchAll(/(?:registerTool\(|registerAppTool\(\s*server,|const TOOL =)\s*"([a-z_]+)"/g)].map((m) => m[1]!));

describe.each(readdirSync(root))("the skill %s", (name) => {
  const files = filesIn(path.join(root, name));
  const text = Object.values(files).join("\n");

  it("is a valid skill, with a manifest of all its files", async () => {
    // The SDK's own rules: frontmatter, a name that matches the folder, sizes and digests. It throws on any problem.
    const entry = await skillEntry(name, files);
    expect(entry.frontmatter.name).toBe(name);
    expect((entry.resources as { uri: string }[]).map((r) => r.uri).sort()).toEqual(Object.keys(files).map((f) => `skill://${name}/${f}`).sort());
  });

  it("names only real tools", () => {
    const named = [...new Set(text.match(/`[a-z]+(?:_[a-z]+)+`/g) ?? [])].map((t) => t.slice(1, -1));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((tool) => !TOOLS.has(tool))).toEqual([]);
  });

  it("points only to files it has, and to every one of them", () => {
    const linked = [...new Set(text.match(/references\/[a-z0-9-]+\.md/g) ?? [])];
    expect(linked.sort()).toEqual(Object.keys(files).filter((f) => f !== "SKILL.md").sort());
  });

  it("has LF line endings, so its digests are the same on every computer", () => {
    expect(text).not.toContain("\r");
  });
});

it("has three or more test questions for each skill, and some that need none", () => {
  // For trying by hand in the apps: only a model can show whether it picks the right skill.
  const questions = JSON.parse(readFileSync(path.join(src, "..", "evals", "skill-choice.json"), "utf8")) as { ask: string; skill: string | null }[];
  const names = [...readdirSync(root), null];
  expect(questions.filter((q) => !names.includes(q.skill))).toEqual([]);
  for (const name of names) expect(questions.filter((q) => q.skill === name).length, String(name)).toBeGreaterThanOrEqual(3);
});
