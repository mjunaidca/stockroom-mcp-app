// What every Stockroom widget needs from the host, in one hook:
//  - a connection to the host (useApp: the MCP Apps handshake over postMessage)
//  - the host's colours and fonts (useHostStyles, pick 6A)
//  - the arguments the model called the tool with (ontoolinput), so the widget
//    can ask for the next page with the SAME filters
//  - the result of the tool that opened this widget (ontoolresult)
//
// Only standard @modelcontextprotocol/ext-apps calls, nothing Claude-only or
// ChatGPT-only, so the same page works in both (AGENTS.md, Target clients).
//
// The widget never fetches data itself. It shows what the tool returned, and
// that tool already ran under the caller's company (forTenant), so the page
// can only ever hold the signed-in company's data.
import { useState } from "react";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps";

// The tool's result as the host passes it: `structuredContent` is the data
// for the widget (and the model), `content` the short text the model reads.
export type ToolResult = {
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
};

export function useStockroomWidget(name: string) {
  const [input, setInput] = useState<Record<string, unknown>>({});
  const [result, setResult] = useState<ToolResult | null>(null);
  const { app, isConnected, error } = useApp({
    appInfo: { name: `stockroom-${name}`, version: "1.0.0" },
    capabilities: {},
    // Register the handler before the handshake, so a result that arrives
    // straight after connecting is not missed.
    onAppCreated: (created: App) => {
      created.ontoolinput = (params) => setInput(params.arguments ?? {});
      created.ontoolresult = (params) => setResult(params as ToolResult);
    },
  });
  useHostStyles(app, app?.getHostContext());
  return { app, isConnected, error, input, result };
}
