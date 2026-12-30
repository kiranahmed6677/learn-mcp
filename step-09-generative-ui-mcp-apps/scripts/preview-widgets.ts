// `npm run preview:widgets`: a pretend chat app on your own computer, to look at
// the widgets without deploying. It shows made-up data and never calls the server.
//
// It shows the built pages, not Vite's development version, inside the same kind
// of locked frame a chat app uses. So what works here is what gets deployed.

import path from "node:path";
import { createServer } from "vite";
import { buildAll, OUT_DIR, WIDGETS_DIR } from "./build-widgets.ts";

await buildAll();
const server = await createServer({
  configFile: false,
  root: path.join(WIDGETS_DIR, "preview"),
  // The built pages are outside root, so allow the step's folder.
  server: { port: 5199, strictPort: true, fs: { allow: [path.join(WIDGETS_DIR, "..")] } },
});

// Rebuild when a widget changes. The page then reloads by itself, because it imports the built files.
let building = Promise.resolve();
server.watcher.add(WIDGETS_DIR);
server.watcher.on("change", (file) => {
  if (file.startsWith(path.join(WIDGETS_DIR, "preview")) || file.startsWith(OUT_DIR)) return;
  building = building.then(buildAll).catch((error: unknown) => console.error(error));
});

await server.listen();
server.printUrls();
