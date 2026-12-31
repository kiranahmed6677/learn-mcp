import type { Playbook } from "./store";

// Turns a playbook into text for a model. An admin wrote it, so it may hold
// something that looks like an instruction. It is shown as data: JSON in a code
// block, under fixed text of ours that says what it is. This lowers the risk but
// can't remove it, so no permission may ever depend on it.

/**
 * JSON puts each text in quotes on its own line, so it can't close the block or
 * start a heading. Backticks and angle brackets are escaped too, so it can't
 * even look like a code fence or a tag.
 */
export function asData(playbook: Playbook): string {
  const json = JSON.stringify(playbook, null, 2).replace(/[`<>]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `\`\`\`json\n${json}\n\`\`\``;
}

/**
 * Our fixed SKILL.md with the company's data in its one place. The same playbook
 * always gives the same text, with no date in it: the text's digest is what an
 * app's saved approval is tied to.
 */
export function renderSkill(template: string, playbook: Playbook): string {
  const parts = template.split("{{COMPANY_DATA}}");
  if (parts.length !== 2) throw new Error("the template needs exactly one {{COMPANY_DATA}}");
  return parts.join(asData(playbook));
}
