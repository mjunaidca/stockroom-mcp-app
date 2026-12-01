// Step 16, prompt 4: ask the person before anything that can't easily be
// undone (risk R1 in SECURITY.md).
//
// The server keeps no memory between the two calls, so the "what we asked"
// travels with the client (the multi round-trip pattern, MCP 2026-07-28):
//
//   1. remove_member(ali@...) arrives. We don't act. We answer
//      input_required: a form ("Type ali@... to remove Ali") plus
//      requestState, our notes ({ tool, hash of the arguments }) sealed with
//      an HMAC and bound to this company and this person, valid 5 minutes.
//   2. The client shows the form; the person types; the client calls
//      remove_member again with the SAME arguments, the answer and the
//      requestState.
//   3. Before our code runs, the SDK checks the seal, the expiry and the
//      binding (a state minted for another company or person is refused,
//      -32602). Then we check it is the same tool and the same arguments,
//      and that what the person typed matches. Only then do we act.
//
// Fallback for clients that can't show a form (they don't declare
// elicitation): the first call returns the summary and the same sealed
// value as a confirmation_code; the second call must send it back with what
// the user typed. Weaker: the MODEL relays the answer (SECURITY.md, R1).
//
// The key (CONFIRM_KEY) is its own Wrangler secret, used for nothing else:
// rotating it only cancels confirmations in flight (at most 5 minutes old).
// Never ask for passwords, tokens or payment details in these forms.
import { createRequestStateCodec, inputRequired, inputResponse, type InputRequiredResult, type McpServer, type RequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { logEvent, type TenantContext } from "./tenant";

export const CONFIRM_TTL_SECONDS = 5 * 60;

// What we seal: which tool, and a fingerprint of its exact arguments. The
// sealed value is readable by the client (signed, not encrypted), so it holds
// no personal data, only a hash.
export interface Sealed {
  tool: string;
  args: string;
}

// One codec per request, bound to the caller: a value minted for Alpha's
// admin fails the binding check when anyone else sends it back.
export function confirmationCodec(tenant: Pick<TenantContext, "orgId" | "userId">): RequestStateCodec<Sealed> {
  return createRequestStateCodec<Sealed>({
    key: env.CONFIRM_KEY,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    bind: () => `${tenant.orgId}\0${tenant.userId}`,
  });
}

// The two extra inputs a confirming tool takes, used only by the fallback.
export const confirmFields = {
  confirmation_code: z
    .string()
    .max(2000)
    .optional()
    .describe("Only when this tool's previous answer gave a confirmation_code: send it back unchanged, with the same other arguments."),
  confirm_text: z
    .string()
    .trim()
    .max(254)
    .optional()
    .describe("Only with confirmation_code: exactly what the USER typed to confirm. Ask the user; never fill this in yourself."),
};

export interface Ask {
  // What will happen, in one or two plain sentences, shown to the person.
  summary: string;
  // The text the person must type (an email, a document id, a word, a
  // month). Undefined for a plain yes/no.
  typed?: string;
}

type Refusal = { content: { type: "text"; text: string }[]; isError: true };
export type Decision = { go: true } | { go: false; reply: Refusal | InputRequiredResult };

const refusal = (text: string): Refusal => ({ content: [{ type: "text", text }], isError: true });

// A stable fingerprint of the arguments: keys sorted at EVERY level, so the
// same arguments always give the same hash, and any change to them, however
// deep, gives another.
//
// Review fix (step 20, a bug since step 16): this used to be
// JSON.stringify(args, Object.keys(args).sort()). A key list passed to
// JSON.stringify is an allow-list applied at every depth, so nested objects
// lost every key not also used at the top level: an order's `items` hashed
// as [{}, {}], and changing a confirmed order's quantities kept the same
// fingerprint.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function fingerprint(args: Record<string, unknown>): Promise<string> {
  const canonicalArgs = canonical(args);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalArgs));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Does this request's client say it can show a form? (2026-07-28: the
// capabilities travel in every request's _meta envelope; `elicitation: {}`
// counts as form support.)
export function clientCanElicit(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const caps = envelope?.["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: { form?: unknown; url?: unknown } } | undefined;
  if (!caps?.elicitation) return false;
  return caps.elicitation.form !== undefined || caps.elicitation.url === undefined;
}

// Step 16, after the live test: with a form, the CLIENT shows the question
// and sends the answer back itself; the model only sees the final result.
// In Claude the model then told the user "it removed the member straight
// away without that step", which was false (the audit log shows
// confirmation_asked, then ok). So a confirmed action's result says how it
// was confirmed. confirmFirst notes it here, per request; reportConfirmations
// adds the sentence to the tool's successful result.
const confirmedBy = new WeakMap<object, string>();

export function reportConfirmations(server: McpServer): void {
  const register = server.registerTool.bind(server);
  const wrapped = (name: string, config: unknown, handler: (...args: never[]) => unknown) => {
    const reporting = async (...args: never[]) => {
      const result = (await handler(...args)) as { isError?: boolean; content?: { type: string; text?: string }[] };
      const note = confirmedBy.get(args[1] as object);
      const first = result?.content?.[0];
      if (note && !result.isError && first?.type === "text") first.text = `${first.text}\n${note}`;
      return result;
    };
    return register(name, config as never, reporting as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;
}

const matches = (typed: string | undefined, expected: string) => typed !== undefined && typed.trim().toLowerCase() === expected.trim().toLowerCase();

// Call right before the action, after the cheap checks (role, the thing
// exists), so the question says exactly what will happen. `args` are the
// tool's own arguments WITHOUT confirmation_code and confirm_text.
export async function confirmFirst(
  ctx: ServerContext,
  tenant: TenantContext,
  codec: RequestStateCodec<Sealed>,
  tool: string,
  args: Record<string, unknown>,
  fallback: { confirmation_code?: string; confirm_text?: string },
  ask: Ask,
): Promise<Decision> {
  const argsHash = await fingerprint(args);
  const sameAction = (s: Sealed) => s.tool === tool && s.args === argsHash;
  const instruction = ask.typed ? `To confirm, type: ${ask.typed}` : "Confirm?";

  // Round 2 of the form: the SDK has already checked the seal, the expiry
  // and the binding, and hands us the decoded notes.
  const state = ctx.mcpReq.requestState<Sealed>();
  if (state !== undefined) {
    if (!sameAction(state)) {
      logEvent(tenant, "confirmation_refused", { tool, reason: "different_action" });
      return { go: false, reply: refusal("That confirmation was for a different action or different details. Nothing was changed. Call the tool again to be asked afresh.") };
    }
    const answer = inputResponse(ctx.mcpReq.inputResponses, "confirm");
    if (answer.kind !== "elicit" || answer.action !== "accept") {
      logEvent(tenant, "confirmation_declined", { tool });
      return { go: false, reply: refusal("The user did not confirm. Nothing was changed.") };
    }
    const ok = ask.typed ? matches(String(answer.content?.confirm_text ?? ""), ask.typed) : answer.content?.confirm === true;
    if (!ok) {
      logEvent(tenant, "confirmation_refused", { tool, reason: "mismatch" });
      return { go: false, reply: refusal(`What was entered did not match. Nothing was changed. ${instruction}`) };
    }
    confirmedBy.set(ctx, ask.typed ? `The user confirmed this in the server's form, typing ${ask.typed}.` : "The user confirmed this in the server's form.");
    return { go: true };
  }

  // Round 2 of the fallback: the code comes back as a tool argument, so we
  // check it ourselves with the same codec (same seal, expiry and binding).
  if (fallback.confirmation_code !== undefined) {
    let sealed: Sealed;
    try {
      sealed = await codec.verify(fallback.confirmation_code, ctx);
    } catch (error) {
      // The reason is a fixed word (mac, expired, bind, malformed), never data.
      logEvent(tenant, "confirmation_refused", { tool, reason: error instanceof Error ? error.message : "invalid" });
      return { go: false, reply: refusal("The confirmation code is invalid, expired (codes last 5 minutes) or belongs to someone else. Nothing was changed. Call the tool again without it to get a new one.") };
    }
    if (!sameAction(sealed)) {
      logEvent(tenant, "confirmation_refused", { tool, reason: "different_action" });
      return { go: false, reply: refusal("That confirmation code was for a different action or different details. Nothing was changed.") };
    }
    if (ask.typed && !matches(fallback.confirm_text, ask.typed)) {
      logEvent(tenant, "confirmation_refused", { tool, reason: "mismatch" });
      return { go: false, reply: refusal(`What the user typed did not match. Nothing was changed. ${instruction}`) };
    }
    confirmedBy.set(ctx, "Confirmed with the confirmation code and the text the user typed.");
    return { go: true };
  }

  // Round 1: ask.
  const sealed = await codec.mint({ tool, args: argsHash }, ctx);
  if (clientCanElicit(ctx)) {
    const requestedSchema = ask.typed
      ? z.object({ confirm_text: z.string().max(254).describe(instruction) })
      : z.object({ confirm: z.boolean().describe("Yes, do it") });
    logEvent(tenant, "confirmation_requested", { tool, via: "elicitation" });
    return {
      go: false,
      reply: inputRequired({
        inputRequests: { confirm: inputRequired.elicit({ message: `${ask.summary}\n\n${instruction}`, requestedSchema }) },
        requestState: sealed,
      }),
    };
  }
  logEvent(tenant, "confirmation_requested", { tool, via: "two_calls" });
  return {
    go: false,
    reply: refusal(
      `Not done yet: this needs the user's confirmation. Show the user exactly this: "${ask.summary}". ` +
        (ask.typed ? `Ask them to type ${ask.typed} to confirm. ` : "Ask them for a clear yes. ") +
        `Only after they answer, call ${tool} again with the same arguments plus confirmation_code: "${sealed}"` +
        (ask.typed ? " and confirm_text: exactly what they typed." : ".") +
        " The code works for 5 minutes, only for you, and only for this exact action.",
    ),
  };
}
