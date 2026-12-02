// Calling a tool from a widget (Step 21). The call goes THROUGH THE HOST
// (app.callServerTool): the host sends it to our /mcp on the same signed-in
// connection, so the server checks the token, the company, the role and the
// scopes exactly as it does for the model. The widget has no address of its
// own and no way to name a company.
//
// A tool that needs a person's confirmation answers with "Not done yet: ..."
// (the two-call fallback, step 16), written for the model. A widget never
// shows that text: ./confirm.ts reads it into a question, and only the
// person's own click on Confirm sends the code back.
import type { App } from "@modelcontextprotocol/ext-apps";
import { textOf } from "./format";
import type { ToolResult } from "./useStockroomWidget";

export async function runTool(app: App | null | undefined, name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string; result?: ToolResult }> {
  if (!app) return { ok: false, text: "Not connected to the chat yet." };
  try {
    const result = (await app.callServerTool({ name, arguments: args })) as ToolResult;
    return { ok: !result.isError, text: textOf(result), result };
  } catch (e) {
    return { ok: false, text: `The call failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}
