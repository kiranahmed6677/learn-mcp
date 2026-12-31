import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { EXAMPLES, type Example } from "./examples";

// A pretend chat app, made with the MCP Apps standard's own host code.

// The strictest rules a chat app may use: nothing from outside, no network.
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

const form = document.querySelector("form")!;
const stage = document.querySelector<HTMLElement>("#stage")!;
const log = document.querySelector("#log")!;
const select = form.elements.namedItem("example") as HTMLSelectElement;
const checked = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).checked;
const theme = () => (checked("dark") ? "dark" : "light") as "dark" | "light";

let bridge: AppBridge | null = null;

async function show({ page, input, result, onCall, canCallTools = true }: Example): Promise<void> {
  await bridge?.close();
  log.textContent = "";
  const frame = document.createElement("iframe");
  frame.title = "Widget";
  frame.setAttribute("sandbox", "allow-scripts"); // no access to this page
  stage.replaceChildren(frame);

  bridge = new AppBridge(null, { name: "preview", version: "1.0.0" }, canCallTools ? { serverTools: {}, updateModelContext: { text: {} } } : {}, { hostContext: { theme: theme() } });
  const connected = bridge;
  connected.oninitialized = async () => {
    await connected.sendToolInput({ arguments: input });
    if (result) await connected.sendToolResult(result);
  };
  connected.onsizechange = ({ height }) => {
    if (height !== undefined) frame.style.height = `${height}px`;
  };
  connected.oncalltool = async (params) => {
    log.textContent += `tool ${params.name} ${JSON.stringify(params.arguments)}\n`;
    await new Promise((done) => setTimeout(done, 600)); // long enough to see the waiting view
    return onCall?.(params.arguments ?? {}) ?? { isError: true, content: [{ type: "text", text: "The preview has no answer for this call." }] };
  };
  connected.onupdatemodelcontext = async ({ content }) => {
    log.textContent += `told the model ${JSON.stringify(content)}\n`;
    return {};
  };
  await connected.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  // Only now, so the widget's first message isn't missed.
  frame.srcdoc = page.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${CSP}">`);
}

for (const name of Object.keys(EXAMPLES)) select.add(new Option(name));
form.addEventListener("change", (event) => {
  document.documentElement.classList.toggle("dark", checked("dark"));
  stage.classList.toggle("narrow", checked("narrow"));
  if (event.target === select) void show(EXAMPLES[select.value]!);
  else bridge?.setHostContext({ theme: theme() });
});
void show(EXAMPLES[select.value]!);
