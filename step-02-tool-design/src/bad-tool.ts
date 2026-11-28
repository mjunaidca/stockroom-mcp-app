// A DELIBERATELY BAD version of delete_note, kept only for comparison
// (see TOOL-DESIGN-COMPARISON.md). It is never registered on the live
// server: index.ts does not import this file, so no model ever sees it.
// Every flaw below is one a real server has shipped with.

import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

export function registerBadDeleteTool(server: McpServer): void {
  server.registerTool(
    // Flaw 1: a vague name. Remove what? A note, a customer, a user?
    "remove",
    {
      // Flaw 2: no description at all, so the model guesses from the name.
      // Flaw 3: a loose schema. Any string is accepted (empty, "the Friday
      // one", a title), so a wrong guess reaches KV instead of failing early.
      inputSchema: z.object({ key: z.string() }),
      // Flaw 4: no annotations. The host can't tell this deletes data, so it
      // can't warn the user before it runs (and can't auto-approve reads).
      // Flaw 5: no outputSchema, so there is nothing typed to check.
    },
    async ({ key }) => {
      // Flaw 6: the caller's string is used as the raw KV key, so the model
      // must know our "note:" key layout, and it can delete any key in the
      // namespace, not just notes.
      // Flaw 7: no existence check, so a typo "succeeds" silently.
      await env.NOTES.delete(key);
      // Flaw 8: a bare "ok", with no ID. The model can't tell the user what
      // was removed, or notice that nothing was.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
