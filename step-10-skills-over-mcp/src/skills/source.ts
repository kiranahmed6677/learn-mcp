import { type Skill, skillEntry, SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import monthlySalesReview from "./v1/monthly-sales-review/SKILL.md";
import summaryTemplate from "./v1/monthly-sales-review/references/summary-template.md";

// The skills this server offers: know-how for a whole job that takes several
// tools. The SDK answers skills/list, skills/get and resources/read, works out
// each file's size and digest, and declares the extension. We decide which
// skills a caller may see, and how long an answer may be kept.
//
// One source serves them all, because the SDK allows one skills extension per server.

/** A skill's files by their path in its folder, such as "SKILL.md". The folder's name is the skill's name. */
type Files = Record<string, string>;

/**
 * The same for every company, so they hold no company's data. The v1 folder is
 * ours only: a skill keeps its address when its text changes, and the new digest
 * tells apps to fetch it and ask for approval again.
 */
const SHARED: Record<string, Files> = {
  "monthly-sales-review": {
    "SKILL.md": monthlySalesReview,
    "references/summary-template.md": summaryTemplate,
  },
};

const source: SkillSource = {
  async list() {
    return { skills: await Promise.all(Object.entries(SHARED).map(([name, files]) => skillEntry(name, files))) };
  },
  async get(uri): Promise<Skill | undefined> {
    const found = locate(uri);
    // Only a SKILL.md is the address of a skill. The SDK refuses undefined with -32602.
    return found?.file === "SKILL.md" ? skillEntry(found.name, found.files) : undefined;
  },
  async read(uri) {
    const found = locate(uri);
    return found && { text: found.files[found.file]!, mimeType: "text/markdown" };
  },
};

/** The file at an address such as skill://monthly-sales-review/SKILL.md, or undefined if we don't serve it. */
function locate(uri: string): { name: string; files: Files; file: string } | undefined {
  const [, name, file] = /^skill:\/\/([^/]+)\/(.+)$/.exec(uri) ?? [];
  // Object.hasOwn, so a name such as "constructor" isn't found by accident.
  if (!name || !file || !Object.hasOwn(SHARED, name)) return undefined;
  const files = SHARED[name]!;
  return Object.hasOwn(files, file) ? { name, files, file } : undefined;
}

/** Holds no caller: each request brings its own to the source. attach(server) in src/server.ts. */
export const skills = new SkillsExtension({
  source,
  // Private, because what a caller sees will depend on their company, and one
  // rule covers every answer. 0: an app asks again, so it never uses an old list.
  cacheHint: { cacheScope: "private", ttlMs: 0 },
});
