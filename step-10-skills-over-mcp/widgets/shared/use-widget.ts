import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { useState } from "react";

// The one place a widget meets the chat app. Only the MCP Apps standard is used,
// so the same page works in every app that supports it.

export interface Widget {
  /** Null until the chat app has answered. */
  app: App | null;
  /** What the model passed to the tool. Null until it arrives. */
  input: Record<string, unknown> | null;
  /** What the tool answered. Null until it arrives. */
  result: CallToolResult | null;
  /** Why there will be no result, in words for the user. */
  problem: string | null;
}

export function useWidget(name: string): Widget {
  const [input, setInput] = useState<Widget["input"]>(null);
  const [result, setResult] = useState<Widget["result"]>(null);
  const [cancelled, setCancelled] = useState(false);

  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // Before connecting, because the result can arrive right after.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (params) => setResult(params);
      created.ontoolcancelled = () => setCancelled(true);
    },
  });
  // The chat app's colours, fonts and light or dark theme.
  useHostStyles(app, app?.getHostContext());

  const problem = error ? "This screen couldn't connect to the chat app." : cancelled && !result ? "The request was cancelled." : null;
  return { app, input, result, problem };
}
