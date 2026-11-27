# Step 01 discussion: what I asked and what I learned

My questions while building this step, with the answers, in the order I asked them. All code quotes are from `src/index.ts` in this folder.

## 1. Where should the handler be created?

**Choice:** (a) once at module level, with a factory that builds a new `McpServer` per request, or (b) inside `fetch` on every request, as Cloudflare's hello example does.

**Decision:** (a).

**Why:** a Worker file has two lifetimes.

| Where it's declared | Lifetime | Shared between users? |
| --- | --- | --- |
| Top of the file (module scope) | As long as that isolate lives: seconds to hours, unknowable | Yes |
| Inside `createServer()` or `fetch` (request scope) | One request | No |

The handler is like a receptionist: it knows the address (`/mcp`) and the rules, nothing about any caller. An `McpServer` is like one phone call: wired to one request and one response. Option (b) works today, but in Step 15 (Events) the handler holds the open subscriptions, and a handler rebuilt on every request would forget them.

## 2. Should `get_time` require a timezone?

**Decision:** no. It is optional and defaults to UTC, and the description tells the model to pass the user's timezone when it knows it. An optional input with a clear default is friendlier and lets me watch the model decide.

## 3. Why do we import both `McpServer` and `createMcpHandler`?

They do two different jobs.

- `McpServer` from `@modelcontextprotocol/server` is the MCP brain. It is the official SDK and knows the protocol: tools, input validation, `tools/list`, `tools/call`. It knows nothing about Cloudflare.
- `createMcpHandler` from `agents/mcp/server` is the Cloudflare adapter. It turns an HTTP `Request` into an MCP message, calls our factory, and turns the answer back into a `Response`. It knows nothing about our tools.

The chef knows the recipes, the waiter takes orders and carries plates. If a client wants this server off Cloudflare, everything inside `createServer()` stays and only the `createMcpHandler` line changes.

## 4. Why the `export default { fetch }` block at the bottom?

It is the Worker's front door. Cloudflare knows nothing about MCP. It looks at the file's default export, finds `fetch`, and calls it for every request. So the file has three layers:

1. `export default { fetch }`: Cloudflare talking to our code.
2. `handler`: HTTP turned into MCP.
3. `createServer()`: what our server can actually do.

`env` (second argument) is where bindings and secrets arrive from Step 2 on. `ctx` lets work continue after the response. `satisfies ExportedHandler<Env>` is a TypeScript-only check that the object has the shape of a Worker.

We don't write `export default handler`, because Cloudflare's docs say a bare function as the default export is treated as a different kind of Worker.

## 5. Cloudflare from zero (book field guide F1)

- **Cloudflare** runs computers in 300+ cities. **Workers** rents that network to run my code near the user.
- **Worker:** one small program at a URL. Each request runs its `fetch`.
- **Isolate:** the light sandbox a Worker runs in. It starts in milliseconds and can be thrown away at any time. A food stall that is set up and packed away many times a day: you can cook there, but nothing left on the counter is there tomorrow.
- **Wrangler:** the command-line tool. `wrangler dev` runs the Worker on my Mac with no account. `wrangler deploy` uploads it.
- **`wrangler.jsonc`:** `name` (part of the URL), `main` (the entry file), `compatibility_date` (behave as the runtime did on this day), `observability` (keep logs).
- **Binding:** a named connection to something outside the code, declared in `wrangler.jsonc`, that appears on `env`.
- **`.dev.vars`:** local secrets. Production uses `wrangler secret put`.
- **`workers.dev`:** my free subdomain. The URL is `<worker name>.<subdomain>.workers.dev`.
- **Free plan:** 100,000 requests a day, 10 ms CPU per request (computing, not waiting), 128 MB memory.

The whole of Cloudflare in this bootcamp answers one question: since the sandbox forgets everything, where do I put things that must last?

## 6. What happens to `let calls = 0` at the top of the file?

**My first answer:** every request gets a new stage, so it is always 0.

**Correction:** it is not always 0. It is unpredictable. Module scope is created once per isolate, not once per request. Two requests to the same isolate see 1 then 2. A request in another city sees 1. When Cloudflare discards the isolate, it starts again at 1. It looks fine in a quick local test and goes wrong in production.

Only things created inside `createServer()` or `fetch` start fresh on every request.

## 7. If module scope is shared between users, why is the handler allowed there?

Sharing is not the problem. What is shared is. Two questions decide it:

1. Does it contain anything about one particular request or user? If yes, don't share it.
2. Would anything break if it vanished right now and got rebuilt? If yes, don't keep it in memory.

The handler holds only the route and a pointer to `createServer`. It is the same for everyone and a new isolate rebuilds an identical one, so it passes both. A counter or a single global `McpServer` fails both.

A shared recipe is fine. A shared plate is not.

**Still open, to revisit in Step 15:** the handler will hold live subscriptions in memory. That is acceptable only because a subscription is an open connection that exists in one isolate anyway and the client reconnects if it is lost. The events themselves and who may receive them must come from a store.

## 8. What is still unknown? (asked before prompt 3)

The decisions so far follow the official docs or npm's metadata and are each a one-line change if wrong. The open questions are elsewhere. Tick them off as they are answered.

**Not verified yet**

- [x] (Yes, both called both tools on 2026-11-27; see section 15.) Do Claude and ChatGPT both talk to this handler cleanly? The 2026-07-28 spec removed the `initialize` handshake, but clients may still send it. The handler's `legacy` option accepts old-style clients by default. Answer at prompt 7.
- [x] What ChatGPT needs on my account to add a custom MCP server. Per OpenAI's help article (2026-11-27): Business or Enterprise/Edu on the web for full access; Pro can connect with read/fetch permissions; Free, Go and Plus are not mentioned. See section 14.
- [x] Does Cloudflare ask for a payment card at sign-up? I deployed without adding one.
- [x] Does the Vitest 4 Workers pool run with `agents` 0.34? Answered at prompt 5: the pool package is deprecated, so I use `@cloudflare/vitest-plugin` 1.9.2 with Vitest 5.1.2 instead, and it runs. See section 12.
- [x] Commit `worker-configuration.d.ts` or ignore it? Committed.
- [x] Keep `observability` in `wrangler.jsonc`? Kept.

**Not seen yet**

- [x] The raw messages: `tools/list`, `tools/call` and their replies (prompt 4). See section 11.
- [x] A tool's name, description and schema are a prompt for the model (prompt 3). See section 9.
- [x] How a Zod schema becomes the JSON Schema the client sees. See section 9.
- [x] A tool error the model can read versus a failed request. See section 9.
- [ ] No auth until Step 4: anyone with the URL can call the server.
- [ ] CORS is wide open by default in the handler (a decision for Step 16).
- [x] Deploying is public and uses my bootcamp-only Cloudflare account. See section 13.
- [ ] `wrangler login` grants a very wide token (it includes `billing (write)`). Production practice is a narrow, Workers-only API token used from CI. Revisit in Steps 16 and 18.

## 9. Prompt 3: the two tools

**A tool is four things the model can see:** `name`, `description`, `inputSchema` and (optionally) `outputSchema`, plus `annotations`. The model never sees the handler function. So each description says what the tool does, when to use it, and what it does not do, pointing at the sibling tool (`greet` says "use get_time for that").

**Zod in, JSON Schema out.** I write

```ts
name: z.string().trim().min(1).max(100).describe("The name of the person to greet...")
```

and the client receives, in the `tools/list` reply,

```json
"name": { "type": "string", "minLength": 1, "maxLength": 100, "description": "The name of the person to greet..." }
```

with `"required": ["name"]`. For `get_time`, `timezone` is `.optional()`, so there is no `required` list. That is how the model knows it may leave it out.

**Two kinds of "it went wrong", both seen locally:**

| What I sent | What came back | Who produced it |
| --- | --- | --- |
| `greet` with `name: "  "` | `isError: true`, "Input validation error ... expected string to have >=1 characters" | The SDK, from the schema, before my handler ran |
| `get_time` with `timezone: "Mars/Olympus"` | `isError: true`, "\"Mars/Olympus\" is not a valid IANA timezone. Use a name like ..." | My handler's `catch` |

Both are normal `result` replies with `isError: true`, which the model can read and fix. Neither is a JSON-RPC `error`, which means the request itself was bad (for example an unknown method, like `tools/list` before any tool existed).

**Annotations.** Both tools are `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`: they change nothing and call no outside service. Clients use these hints to decide whether to ask the user before running a tool.

**Text and structured content together.** Each tool returns a sentence in `content` (for the model to read) and the same facts in `structuredContent` (typed, matching `outputSchema`), which is the bootcamp's convention and what widgets will use from Step 9.

**Why `new Date()` is inside the handler.** At module scope the clock would be read once, when the isolate started, and every later call would report that stale time. Same lesson as the counter in section 6.

## 10. Prompt 4: running it locally and inspecting it

- `npm run dev` runs the Worker on my Mac at `http://localhost:8787`. The MCP endpoint is `http://localhost:8787/mcp`. `GET /` is a 404 on purpose: this Worker only serves `/mcp`.
- The **MCP Inspector** is a test client. It does what Claude does (list the tools, call one) but with no model in the middle, so if something fails here the fault is in my server, not in the model or the connector settings.
- It has two modes I used: `--cli` (one command, JSON out, good for scripts and CI) and the default web page (forms and a history of every message).
- Its "inspector port" has nothing to do with Wrangler's `--inspector-port`, which is for a JavaScript debugger.

## 11. Reading one raw request and reply

I sent this with `curl` to the local server:

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"greet","arguments":{"name":"Muhammad"}}}
```

and got back:

```
event: message
data: {"result":{"content":[{"type":"text","text":"Hello, Muhammad! Welcome to Stockroom."}],"structuredContent":{"greeting":"Hello, Muhammad! Welcome to Stockroom."}},"jsonrpc":"2.0","id":1}
```

**My answers (all correct):** `jsonrpc` is the version of the message format, `id` identifies this request, `method` says which MCP operation is called, `params` carries the tool name and its arguments.

**What I added after:**

- The reply carries the same `id` as the request. That is how a client matches replies to requests when several are in flight and come back in any order.
- `content` is for the model to read (a list of blocks, here one sentence). `structuredContent` is the same fact as named fields matching `outputSchema`, for programs and widgets. With `get_time` the difference is visible: one sentence versus three fields.
- `event: message` and `data:` are the Server-Sent Events wrapper. My request said it accepts JSON or a stream, and the handler chose the stream. That is the "Streamable" in Streamable HTTP: one connection can carry several messages. The JSON-RPC reply is everything after `data: `.
- A reply has exactly one of `result` or `error`. A tool that fails politely still returns `result` with `isError: true`.

## 12. Prompt 5: proving the server keeps no state

**The test** (`test/stateless.test.ts`) builds 20 names, `Customer-1` to `Customer-20`, and sends 20 `tools/call` requests for `greet` with `Promise.all`, so all 20 are in flight at once. It checks that every reply has the `id` of its own request and the greeting for its own name, and that there are 20 different greetings. Run it with `npm test`.

**It runs inside the real Workers runtime**, not Node. `vitest.config.ts` uses Cloudflare's Vitest plugin, which starts `workerd` with my `wrangler.jsonc`. The test reaches the Worker through `exports.default.fetch(...)`, which is the same `export default { fetch }` front door from section 4.

**What breaks with one global `McpServer`: I tried it.** I changed two lines to build the server once at module level and return that same object from the factory. The test failed immediately: requests came back `500` instead of `200`. An `McpServer` is wired to one request's transport, so a second request arriving while the first is still connected has nowhere to go. I then restored the file and the test passed again.

So the failure is loud here (a crash), which is the lucky case. The quiet version of the same mistake is my own data at module scope, like the `let calls = 0` counter in section 6, or a "current user" variable: nothing crashes, and one caller simply gets another caller's value.

**Package note.** The prompt says "the Workers test pool". That package (`@cloudflare/vitest-pool-workers`) is deprecated and renamed to `@cloudflare/vitest-plugin`. The old one also failed `npm audit` with 6 high advisories. I use the new one. Feedback entry 2 has the details.

## 13. Prompt 6: deploying

**Live URL:** `https://learn-mcp-step-01.mjunaidca.workers.dev/mcp`

**What happened, in order**

1. `npx wrangler login` in my own terminal. It opens the browser and I approve it. The token is stored in my home folder (`~/Library/Preferences/.wrangler`), not in the project, so nothing secret is in git.
2. `npx wrangler whoami` to confirm which account. The token is very wide (it includes `billing (write)`), which is why the bootcamp wants a bootcamp-only account.
3. `npx wrangler deploy --dry-run` builds without publishing: 213 KB compressed, no bindings.
4. The first real deploy, run by Claude, failed: the account had no `workers.dev` subdomain, and a non-interactive command cannot answer the question. The dashboard link in Wrangler's error was a 404.
5. I ran `npx wrangler deploy` in my own terminal, chose the subdomain `mjunaidca`, and it deployed in about 10 seconds.
6. For the first minute the URL failed with a TLS handshake error. A new subdomain needs a moment for its certificate. Then it worked.

**What was checked on the live URL**

- `tools/list` returns `greet` and `get_time`.
- `greet` and `get_time` both answer correctly.
- `GET /` is 404 and `GET /mcp` is 405: the server only accepts `POST` on `/mcp`, as a stateless server should.
- An old-style `initialize` request (protocol `2025-06-18`) is answered too. So clients that have not moved to the 2026-07-28 spec can still connect. This is the handler's `legacy` option, on by default.

**Words from the deploy output**

- **Version ID:** every deploy creates a new version of the Worker. Cloudflare can roll back to an earlier one.
- **Worker Startup Time (63 ms):** how long the module scope takes to run when a new isolate starts. This is the "once per isolate" work from section 1.

## 14. Prompt 7: connecting from Claude and ChatGPT

**URL to use everywhere:** `https://learn-mcp-step-01.mjunaidca.workers.dev/mcp`

**Claude (claude.ai and Claude Desktop, one setup)**

1. Open `https://claude.ai/customize/connectors` (**Customize > Connectors**).
2. **+ Add**, then **Add custom connector**.
3. Name: `Stockroom Step 01`. URL: the one above. **Continue**.
4. Authentication: **No sign in**. **Add**.
5. In a new chat, click **+**, open **Connectors**, and switch the connector on.
6. The connector lives on my Claude account, so Claude Desktop shows it too after a restart. There is no second setup.

Test prompt: `Use the Stockroom connector to greet Ayesha.`

**ChatGPT (web only)**

1. Open `https://chatgpt.com/plugins`.
2. The plus button, then **Add custom MCP server**.
3. Name: `Stockroom Step 01`. Under **Connection**, **Server URL**: the one above.
4. Authentication: **No authentication**.
5. Tick **I understand and want to continue**, then **Create as a plugin**. Review the two tools it finds, then install the plugin.
6. In a new chat, type `@`, pick the plugin, then ask.

Test prompt: `@Stockroom Step 01 greet Ayesha`

**Why the two clients treat my tools differently.** ChatGPT treats any tool without `readOnlyHint` as a write action and asks for confirmation. Both of my tools set `readOnlyHint: true`, so they should run without that prompt. This is the first place the annotations from section 9 visibly matter.

**The connection is made by their servers, not my laptop.** Claude and ChatGPT call my Worker from Anthropic's and OpenAI's data centres. That is why the URL must be public HTTPS on port 443, and why `localhost` can never be added as a connector.

## 15. It works in both clients, and what annotations really do

**Result (2026-11-27).** I typed "call all tools of stockroom mcp" in each client.

- **Claude** (`claude.png`): called `get_time` with `timezone: "Asia/Karachi"` and `greet` with `name: "Junaid"`. It chose both inputs itself and said so, including "it defaults to UTC if omitted", which it read from my parameter description.
- **ChatGPT** (`chatgpt.png`): called `greet` ("Hello, Jaz!") and `get_time` for Asia/Karachi. 2 of 2 successful.

Neither client was given a name or a timezone. Both filled the inputs from the schema and descriptions alone.

**My question: what does "Claude read the `readOnlyHint` annotations and sorted the tools by them" mean?**

Each tool carries a small `annotations` object next to its description. It is sent in the `tools/list` reply. Mine say:

```ts
annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
```

| Hint | Question it answers | Default if I leave it out |
| --- | --- | --- |
| `readOnlyHint` | Does this tool only read, changing nothing? | `false` (assume it writes) |
| `destructiveHint` | If it writes, can it delete or overwrite? | `true` (assume the worst) |
| `idempotentHint` | Is calling it twice the same as once? | `false` |
| `openWorldHint` | Does it reach outside systems (the web, email)? | `true` |

The defaults are pessimistic on purpose: a tool that says nothing is treated as a dangerous write.

**The model does not use these to choose a tool.** The description does that. The **client app** uses them to decide how careful to be:

- Claude's connector page listed mine under "Read-only tools: get_time, greet". That grouping came from `readOnlyHint: true`. Write tools get a separate group with stricter permission settings.
- ChatGPT asks for confirmation before any tool that lacks `readOnlyHint`. Mine have it, so both ran without a confirmation step.
- Claude also showed my `title` values in the chat ("Greet a person"), not the raw names.

If I had left the annotations out, the same two harmless tools would have been filed as write actions and each call would stop to ask.

**They are hints, not security.** A server can lie in its annotations, so clients treat them as labels from a server the user chose to trust. Real protection is in the server: auth (Step 4), row-level security (Step 6), confirmations for destructive actions (Step 16). And if I mark a tool read-only when it actually writes, I have removed the user's safety prompt, which is my fault, not the client's.

## 16. Prompt 8: review

Nothing was removed. The code is one 110-line file and every part is used. Checked at the end: `npm run typecheck` passes, `npm test` passes, `npm audit` reports 0, and no account ID, email or secret appears in any file.

**Still open after this step**

- Decided: `worker-configuration.d.ts` (generated, 638 KB) is committed, so a type-check works straight after `npm install`.
- Decided: `observability` stays on.
- The cosmetic "UTC (UTC)" wording in `get_time`.
- The wide `wrangler login` token (Steps 16 and 18).
- CORS open to any origin (Step 16).
- Whether Cloudflare asks for a payment card at sign-up: I did not have to add one to deploy.
