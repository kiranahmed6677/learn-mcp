import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OUT_DIR, WIDGET_NAMES, WIDGETS_DIR } from "./build-widgets.ts";

// A chat app shows a widget in a locked frame, so its page must bring everything along.
// These read the built files themselves, the ones that get deployed.

const builtPage = (name: string) => readFileSync(path.join(OUT_DIR, `${name}.html`), "utf8");

describe("the widget build", () => {
  it("covers every widget folder", () => {
    const folders = readdirSync(WIDGETS_DIR, { withFileTypes: true }).filter((f) => f.isDirectory() && !["shared", "preview"].includes(f.name));
    expect([...WIDGET_NAMES].sort()).toEqual(folders.map((f) => f.name).sort());
  });

  it.each(WIDGET_NAMES)("%s is one page that loads nothing from outside", (name) => {
    // Take the scripts out first: they are code, and React's code has words like "<style>" in it.
    const markup = builtPage(name).replace(/(<script[^>]*>)[\s\S]*?<\/script>/g, "$1</script>");
    expect(markup).toContain("<script");
    expect(markup).not.toMatch(/\b(src|href)=/);
    const styles = [...markup.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join();
    expect(styles).toContain("--text"); // our styles are inside
    expect(styles).not.toMatch(/@import|url\((?!["']?data:)/);
  });

  it.each(WIDGET_NAMES)("%s uses only the standard, nothing of one chat app", (name) => {
    expect(builtPage(name)).not.toMatch(/window\.openai|openai:set_globals/);
  });
});
