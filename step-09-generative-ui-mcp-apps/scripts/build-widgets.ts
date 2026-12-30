// Builds each widget into one self-contained page: dist/widgets/<name>.html.
//
//   npm run build:widgets      (dev, test and deploy run it first)
//
// One file, because the chat app shows the page in a locked frame that can't load
// scripts or styles from anywhere. The Worker imports the files as text
// (src/ui/resources.ts), so they are deployed inside it.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = path.join(import.meta.dirname, "..");
export const WIDGETS_DIR = path.join(root, "widgets");
export const OUT_DIR = path.join(root, "dist", "widgets");

/** Every widget: a folder in widgets/ with an index.html. */
export const WIDGET_NAMES = ["orders-table", "sales-chart", "order-form"] as const;

/** Builds one widget and returns its page. */
async function buildWidget(name: string): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "warn",
    root: path.join(WIDGETS_DIR, name),
    plugins: [react(), viteSingleFile()],
    build: { write: false },
  });
  if (!("output" in result)) throw new Error(`${name}: expected one build result.`);
  const [page, ...others] = result.output;
  // A second file would be missing in the chat, and the widget would stay blank.
  if (page.fileName !== "index.html" || !("source" in page) || others.length > 0) {
    throw new Error(`${name}: the build made ${result.output.map((f) => f.fileName).join(", ")} instead of one page.`);
  }
  return String(page.source);
}

export async function buildAll(): Promise<void> {
  // Always React's small, fast version, whatever the terminal has set.
  process.env.NODE_ENV = "production";
  await mkdir(OUT_DIR, { recursive: true });
  await Promise.all(
    WIDGET_NAMES.map(async (name) => {
      const html = await buildWidget(name);
      await writeFile(path.join(OUT_DIR, `${name}.html`), html);
      const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
      console.log(`built ${name}.html: ${kb(Buffer.byteLength(html))}, ${kb(gzipSync(html).length)} compressed`);
    }),
  );
}

if (import.meta.main) await buildAll();
