import { ProtocolError, ProtocolErrorCode, type ServerContext } from "@modelcontextprotocol/server";
import { type Skill, skillEntry, SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { errorCode } from "../db/client";
import { renderSkill } from "../playbook/render";
import { isEmpty, readPlaybook } from "../playbook/store";
import { requireTenant } from "../tenant/context";
import companyPlaybook from "./v1/company-playbook/SKILL.md";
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

/** Its text is made for the caller's company. The address is the same for all, so it holds no company to guess or change. */
const PLAYBOOK = "company-playbook";

/** A skill's files as this caller may see them, or undefined when there is no such skill for them. */
async function filesOf(name: string, ctx: ServerContext): Promise<Files | undefined> {
  // Object.hasOwn, so a name such as "constructor" isn't found by accident.
  if (Object.hasOwn(SHARED, name)) return SHARED[name];
  return name === PLAYBOOK ? playbookFiles(ctx) : undefined;
}

/** Undefined until an admin sets a playbook, so it then looks like any unknown skill. */
async function playbookFiles(ctx: ServerContext): Promise<Files | undefined> {
  const { orgId, requestId } = requireTenant(ctx);
  try {
    const playbook = await readPlaybook(ctx);
    return isEmpty(playbook) ? undefined : { "SKILL.md": renderSkill(companyPlaybook, playbook) };
  } catch (error) {
    // Codes only, as in src/tools/errors.ts: the full error can quote a row.
    // An error, not "no such skill": an app could take that as removed.
    console.error({ orgId, requestId, skill: PLAYBOOK, error: errorCode(error) });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The company's playbook can't be read right now. Try again in a moment.");
  }
}

/** skill://monthly-sales-review/SKILL.md gives its name and its file's path. */
function split(uri: string): { name: string; file: string } | undefined {
  const [, name, file] = /^skill:\/\/([^/]+)\/(.+)$/.exec(uri) ?? [];
  return name && file ? { name, file } : undefined;
}

const source: SkillSource = {
  async list(_params, ctx) {
    const skills: Skill[] = [];
    for (const name of [...Object.keys(SHARED), PLAYBOOK]) {
      const files = await filesOf(name, ctx);
      if (files) skills.push(await skillEntry(name, files));
    }
    return { skills };
  },
  async get(uri, ctx) {
    const at = split(uri);
    // Only a SKILL.md is the address of a skill. The SDK refuses undefined with -32602.
    if (at?.file !== "SKILL.md") return undefined;
    const files = await filesOf(at.name, ctx);
    return files && skillEntry(at.name, files);
  },
  async read(uri, ctx) {
    const at = split(uri);
    const files = at && (await filesOf(at.name, ctx));
    return files && Object.hasOwn(files, at.file) ? { text: files[at.file]!, mimeType: "text/markdown" } : undefined;
  },
};

/** Holds no caller: each request brings its own to the source. attach(server) in src/server.ts. */
export const skills = new SkillsExtension({
  source,
  // Private, because what a caller sees depends on their company, and one rule
  // covers every answer. 0: an app asks again, so it never uses an old list.
  cacheHint: { cacheScope: "private", ttlMs: 0 },
});
