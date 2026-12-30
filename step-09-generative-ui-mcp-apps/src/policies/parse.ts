// Splits a policy document into passages: one per rule, each with its line
// number. A passage of one rule makes the match, the citation and the answer all
// about the same thing (book lesson 19.13).
//
// The format:
//   # Returns                          line 1: the title
//                                      empty lines and "## headings" are skipped
//   1. Unopened items can come back.   a rule: a number, a dot, one line of text

export const LIMITS = { characters: 20_000, rules: 100, ruleCharacters: 1_000, titleCharacters: 200 } as const;

/** The same rule as the check in db/migrations/0010. */
export const DOCUMENT_NAME = /^[a-z0-9][a-z0-9-]{0,95}\.md$/;

export interface Policy {
  title: string;
  rules: { line: number; content: string }[];
}

/** The document can't be used as it is. The message says how to fix it, and is safe to show. */
export class PolicyFormatError extends Error {
  override name = "PolicyFormatError";
}

export function parsePolicy(text: string): Policy {
  if (text.length > LIMITS.characters) {
    throw new PolicyFormatError(`The document has ${text.length} characters. The limit is ${LIMITS.characters}: split it into two documents.`);
  }
  if (text.includes("\0")) throw new PolicyFormatError("The document holds a character that can't be saved (a zero byte). Remove it.");
  // Some editors put an invisible mark (a BOM) at the start of a file.
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).map((line) => line.trim());

  const title = /^#\s+(.+)$/.exec(lines[0]!)?.[1];
  if (!title || title.length > LIMITS.titleCharacters) {
    throw new PolicyFormatError(`Line 1 must be the title, such as "# Returns", in at most ${LIMITS.titleCharacters} characters.`);
  }

  const rules: Policy["rules"] = [];
  const unclear: number[] = [];
  lines.slice(1).forEach((text, i) => {
    const line = i + 2; // the title is line 1
    if (text === "" || /^##+\s/.test(text)) return;
    const content = /^\d+[.)]\s+(.+)$/.exec(text)?.[1];
    if (content === undefined) unclear.push(line);
    else if (content.length > LIMITS.ruleCharacters) {
      throw new PolicyFormatError(`The rule on line ${line} has ${content.length} characters. The limit is ${LIMITS.ruleCharacters}: split it into two rules.`);
    } else rules.push({ line, content });
  });
  // Skipping these would lose part of a policy without anybody noticing.
  if (unclear.length > 0) {
    const shown = unclear.slice(0, 10).join(", ") + (unclear.length > 10 ? ", ..." : "");
    throw new PolicyFormatError(`Not a numbered rule or a heading: line ${shown}. Write each rule on one line, such as "1. Unopened items can come back."`);
  }
  if (rules.length === 0) throw new PolicyFormatError('The document has no rules. Write each one on its own line, such as "1. Unopened items can come back."');
  if (rules.length > LIMITS.rules) throw new PolicyFormatError(`The document has ${rules.length} rules. The limit is ${LIMITS.rules}: split it into two documents.`);
  return { title, rules };
}
