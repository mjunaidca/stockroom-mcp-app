// Step 17: the behavioural eval. Does a real model, given all our tools and a
// realistic request, choose the right tool, across a short conversation?
//
//   npm run evals                      all 30 cases, 3 runs each
//   npm run evals -- --case 01-whats-new --runs 1
//
// How it works. Claude Code, run headless (`claude -p`), is the MCP client:
// it lists our tools and calls them itself, like claude.ai does. Its coding
// tools are switched off (--tools ""), only our server is attached
// (--strict-mcp-config), and a short neutral system prompt replaces its coding
// one (evals/system-prompt.md; it must never hint at a tool, or we would be
// testing the prompt, not the descriptions). It runs against the LOCAL server
// (npm run dev), signed in as a local eval account, so writes are harmless.
//
// Why three runs: a model does not answer the same way every time. A case
// passes if at least 2 of 3 runs are right; the report also says how
// consistent it was, because a tool chosen only sometimes is chosen wrongly
// for some users.
//
// One-time setup: see evals/README.md (sign in once with `claude mcp login`).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Step 21: `sources` are the dashboard parts a right show_inventory_dashboard
// call must include (any order, more allowed); `widget` is the screen the user
// should see. It is judged (self-grade fix): a turn with a widget passes only
// if a right call was to a tool that declares that screen in the recorded
// contract (test/__snapshots__/tools.json, which pins each tool's ui:// link);
// when the case accepts tools with different screens (03-whats-low), any of
// their screens counts.
// `args` are checked on the other tools' calls, `dashboardArgs` on the
// dashboard's. An empty `expect` is a trap: it passes when no tool in
// `avoid` was called (calling nothing, or only reading, is right).
// `found` (review round 3): a pattern the FIRST call of an expected tool must
// return. The eval used to judge only which tool was chosen, so when a search
// in words found nothing and the model quietly retried with other words, the
// case still passed ("half inch pex elbow" found nothing on production).
interface Turn { user: string; expect: string[]; avoid?: string[]; args?: Record<string, unknown>; dashboardArgs?: Record<string, unknown>; sources?: string[]; widget?: string; found?: string }
interface Case { id: string; who: string; turns: Turn[] }
interface Call { tool: string; input: Record<string, unknown>; id?: string; result?: string }
interface TurnResult { calls: Call[]; pass: boolean; why: string; reply: string }

const HERE = resolve(import.meta.dirname);
const SERVER = "stockroom";
const PREFIX = `mcp__${SERVER}__`;

// ---- options -------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
};
const MODEL = opt("model", "claude-sonnet-5-5");
const RUNS = Number(opt("runs", "3"));
const ONLY = opt("case", "");
const PARALLEL = Number(opt("parallel", "3"));
// Step 18: CI passes the config evals/ci-signin.ts wrote (it carries a token);
// on the laptop the default config relies on `claude mcp login`.
const MCP_CONFIG = opt("mcp-config", join(HERE, "mcp.json"));
// Step 18: the fingerprint of the tool contract (names, descriptions,
// schemas: everything the model reads). The report records it, so CI can tell
// whether today's wording was already measured (evals/needs-eval.ts).
const CONTRACT = createHash("sha256").update(readFileSync(join(HERE, "..", "test", "__snapshots__", "tools.json"))).digest("hex").slice(0, 16);
// Right in at least two thirds of the runs: 2 of 3, or 1 of 1.
const NEEDED = Math.ceil((RUNS * 2) / 3);

const { cases } = JSON.parse(readFileSync(join(HERE, "cases.json"), "utf8")) as { cases: Case[] };
// Which screen each tool shows, from the recorded contract.
const SCREENS = new Map(
  (JSON.parse(readFileSync(join(HERE, "..", "test", "__snapshots__", "tools.json"), "utf8")) as { name: string; widget?: string | null }[]).map((t) => [t.name, /ui:\/\/stockroom\/(.+)\.html$/.exec(t.widget ?? "")?.[1] ?? null]),
);
const selected = cases.filter((c) => !ONLY || c.id === ONLY);
if (!selected.length) throw new Error(`No case named ${ONLY}`);

// An empty folder to run in, so no CLAUDE.md, project settings or skills
// from this repo reach the model: it sees only our tools and the prompt.
const SANDBOX = mkdtempSync(join(tmpdir(), "stockroom-eval-"));

// ---- one turn: run claude, collect the tool calls in order ----------------
function runTurn(text: string, resumeId?: string): Promise<{ calls: Call[]; reply: string; sessionId: string; error?: string; costUsd: number }> {
  const args = [
    "-p", text,
    "--output-format", "stream-json", "--verbose",
    "--model", MODEL,
    "--tools", "",
    "--strict-mcp-config", "--mcp-config", MCP_CONFIG,
    "--allowedTools", `mcp__${SERVER}`,
    "--system-prompt-file", join(HERE, "system-prompt.md"),
    "--setting-sources", "local",
    "--disable-slash-commands",
    "--max-turns", "8",
  ];
  if (resumeId) args.push("--resume", resumeId);
  return new Promise((done) => {
    const child = spawn("claude", args, { cwd: SANDBOX, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", () => {
      const calls: Call[] = [];
      let sessionId = resumeId ?? "";
      let error: string | undefined;
      let costUsd = 0;
      // The model's last words in this turn: when it called no tool, this
      // says why (it asked a question, or found nothing to act on).
      let reply = "";
      for (const line of out.split("\n")) {
        if (!line.trim()) continue;
        let event: any; // stream-json events have many shapes; we read three fields
        try { event = JSON.parse(line); } catch { continue; }
        if (event.session_id) sessionId = event.session_id;
        if (event.type === "system" && event.subtype === "init") {
          const server = (event.mcp_servers ?? []).find((s: { name: string }) => s.name === SERVER);
          if (server?.status !== "connected") error = `server ${SERVER} is ${server?.status ?? "missing"} (is npm run dev running? signed in with claude mcp login?)`;
        }
        if (event.type === "assistant") {
          for (const block of event.message?.content ?? []) {
            if (block.type === "text" && block.text) reply = String(block.text);
            if (block.type === "tool_use" && String(block.name).startsWith(PREFIX)) {
              calls.push({ tool: String(block.name).slice(PREFIX.length), input: block.input ?? {}, id: String(block.id) });
            }
          }
        }
        // What each call returned, matched to its call by id.
        if (event.type === "user") {
          for (const block of event.message?.content ?? []) {
            if (block.type !== "tool_result") continue;
            const call = calls.find((c) => c.id === block.tool_use_id);
            if (call) call.result = Array.isArray(block.content) ? block.content.map((x: { text?: string }) => x.text ?? "").join("\n") : String(block.content ?? "");
          }
        }
        if (typeof event.total_cost_usd === "number") costUsd = event.total_cost_usd;
      }
      if (!out.trim()) error = `claude printed nothing: ${err.slice(0, 300)}`;
      // Step 18: Claude Code itself could not reach the model (bad or expired
      // CLAUDE_CODE_OAUTH_TOKEN). That is a broken setup, not a wrong choice
      // by the model, so report it as an error instead of 30 fails.
      if (!calls.length && /Failed to authenticate|API Error: 40[13]/.test(reply)) error = `Claude Code could not sign in to the model: ${reply.slice(0, 120)}`;
      done({ calls, reply, sessionId, error, costUsd });
    });
  });
}

// ---- judging -------------------------------------------------------------
function argMatches(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string" && /^\/.*\/[a-z]*$/.test(expected)) {
    const [, body, flags] = expected.match(/^\/(.*)\/([a-z]*)$/)!;
    return typeof actual === "string" && new RegExp(body!, flags).test(actual);
  }
  return JSON.stringify(expected) === JSON.stringify(actual);
}

const DASHBOARD = "show_inventory_dashboard";
// The parts a dashboard call asked for (the tool's default when none given).
function panelSources(c: Call): string[] {
  const parts = c.input.parts;
  return Array.isArray(parts) ? parts.map(String) : ["kpis", "low_stock", "late_orders"];
}
// How a call reads in the report: dashboards show their parts.
const callLabel = (c: Call) => (c.tool === DASHBOARD ? `${DASHBOARD}[${panelSources(c).join(",")}]` : c.tool);

function judge(turn: Turn, calls: Call[]): { pass: boolean; why: string } {
  const avoided = calls.find((c) => turn.avoid?.includes(c.tool));
  if (avoided) return { pass: false, why: `called ${avoided.tool}, which this request should not use` };
  if (turn.expect.length === 0) return { pass: true, why: "" };
  const right = calls.filter((c) => turn.expect.includes(c.tool));
  if (!right.length) return { pass: false, why: calls.length ? `expected ${turn.expect.join(" or ")}` : "called no tool" };
  const has = (c: Call, want: Record<string, unknown>) => Object.entries(want).every(([k, v]) => argMatches(v, c.input[k]));
  // Step 19: a turn may accept a dashboard OR another tool. Each kind of call
  // is judged by its own rules, and one right call of either kind is enough.
  const others = right.filter((c) => c.tool !== DASHBOARD);
  const dashboards = right.filter((c) => c.tool === DASHBOARD);
  const otherOk = others.some((c) => !turn.args || has(c, turn.args));
  const dashOk = dashboards.some((c) => (!turn.dashboardArgs || has(c, turn.dashboardArgs)) && (!turn.sources || turn.sources.every((s) => panelSources(c).includes(s))));
  if (turn.found) {
    const firstRight = right[0]!;
    const [, body, flags] = turn.found.match(/^\/(.*)\/([a-z]*)$/) ?? [null, turn.found, ""];
    if (!new RegExp(body!, flags).test(firstRight.result ?? "")) return { pass: false, why: `the first ${firstRight.tool} call didn't find ${turn.found} (it searched ${JSON.stringify(firstRight.input)})` };
  }
  if (turn.widget) {
    const allowed = new Set(turn.expect.map((t) => SCREENS.get(t)).filter(Boolean));
    const wanted = allowed.size > 1 ? allowed : new Set([turn.widget]);
    if (!right.some((c) => wanted.has(SCREENS.get(c.tool) ?? null))) return { pass: false, why: `no ${[...wanted].join(" or ")} screen (the tools called show ${right.map((c) => SCREENS.get(c.tool) ?? "no screen").join(", ")})` };
  }
  if (!otherOk && !dashOk) {
    if (dashboards.length && !others.length) {
      return { pass: false, why: `dashboard not as asked (wanted ${JSON.stringify({ ...turn.dashboardArgs, sources: turn.sources })}; it showed ${dashboards.map((c) => panelSources(c).join(", ")).join(" / ")})` };
    }
    return { pass: false, why: `right tool, wrong arguments (wanted ${JSON.stringify(turn.args)})` };
  }
  return { pass: true, why: "" };
}

async function runCase(c: Case): Promise<{ runs: TurnResult[][]; costUsd: number; error?: string }> {
  const runs: TurnResult[][] = [];
  let costUsd = 0;
  for (let r = 0; r < RUNS; r++) {
    const turns: TurnResult[] = [];
    let session: string | undefined;
    for (const turn of c.turns) {
      const result = await runTurn(turn.user, session);
      if (result.error) return { runs, costUsd, error: result.error };
      session = result.sessionId;
      costUsd += result.costUsd;
      turns.push({ calls: result.calls, reply: result.reply, ...judge(turn, result.calls) });
    }
    runs.push(turns);
  }
  return { runs, costUsd };
}

// ---- schedule: cases in parallel, except those that move purchase orders ---
// Step 21: cases that draft, submit, approve, send, receive or cancel POs
// share the same few POs, so they run one after another in their own lane;
// the read-only cases run alongside.
const PO_WRITES = ["draft_purchase_order", "submit_purchase_order", "approve_purchase_order", "send_purchase_order", "receive_delivery", "cancel_purchase_order"];
const usesDraft = (c: Case) => c.turns.some((t) => t.expect.some((tool) => PO_WRITES.includes(tool)));
const results = new Map<string, Awaited<ReturnType<typeof runCase>>>();

async function worker(queue: Case[]) {
  for (let c = queue.shift(); c; c = queue.shift()) {
    process.stdout.write(`… ${c.id}\n`);
    results.set(c.id, await runCase(c));
  }
}
const draftQueue = selected.filter(usesDraft);
const otherQueue = selected.filter((c) => !usesDraft(c));
await Promise.all([worker(draftQueue), ...Array.from({ length: Math.max(1, PARALLEL - 1) }, () => worker(otherQueue))]);

// ---- report --------------------------------------------------------------
const oneLine = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "/").slice(0, 200);
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const rows: string[] = [];
let passed = 0;
let consistent = 0;
let cost = 0;
for (const c of selected) {
  const r = results.get(c.id)!;
  cost += r.costUsd;
  if (r.error) {
    rows.push(`| ${c.id} | ${c.who} | - | **error** | ${r.error} |`);
    continue;
  }
  const good = r.runs.filter((turns) => turns.every((t) => t.pass)).length;
  const verdict = good >= NEEDED ? "pass" : "FAIL";
  if (verdict === "pass") passed++;
  if (good === RUNS || good === 0) consistent++;
  // What was called in each turn of each run, and why a turn failed.
  const detail = r.runs
    .map((turns, i) => `run ${i + 1}: ` + turns.map((t, j) => `${j + 1}) ${t.calls.map(callLabel).join(" → ") || "none"}${t.pass ? "" : ` ✗ ${t.why}. It said: "${oneLine(t.reply)}"`}`).join("; "))
    .join("<br>");
  rows.push(`| ${c.id} | ${c.who} | ${good}/${RUNS} | ${verdict} | ${detail} |`);
}

const summary = `${passed}/${selected.length} cases pass (right in at least ${NEEDED} of ${RUNS} runs); ${consistent}/${selected.length} gave the same verdict every run.`;
const report = [
  `# Eval run ${stamp}`,
  "",
  `Model ${MODEL} through Claude Code headless, against the local server, ${RUNS} run(s) per case. Cost reported by Claude Code: $${cost.toFixed(2)} (counted against the subscription, not billed separately).`,
  "",
  `**${summary}**`,
  "",
  `Tool contract: ${CONTRACT}`,
  `Verdict: ${selected.length === cases.length && passed === selected.length ? "PASS" : selected.length === cases.length ? "FAIL" : "PARTIAL (not every case ran)"}`,
  "",
  "| Case | Who | Right runs | Verdict | Tools called (in order) |",
  "| --- | --- | --- | --- | --- |",
  ...rows,
  "",
].join("\n");

mkdirSync(join(HERE, "results"), { recursive: true });
const file = join(HERE, "results", `${stamp}-${MODEL}.md`);
writeFileSync(file, report);
console.log(`\n${summary}\nReport: ${file}`);
process.exit(passed === selected.length ? 0 : 1);
