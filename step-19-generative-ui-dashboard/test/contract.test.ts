// Step 17: the tool contract. Every test elsewhere checks what a tool DOES;
// this file checks what the model READS before it picks a tool: the names,
// descriptions, annotations and input schemas in tools/list.
//
// Two kinds of check:
// 1. Rules every tool must follow (AGENTS.md coding conventions). These fail
//    when someone adds a tool that breaks them.
// 2. A recorded copy of the whole list (test/__snapshots__/tools.json). This
//    fails on PURPOSE when any wording changes, even if nothing is broken:
//    no test can tell whether the model will still choose the right tool, so
//    the failure hands that question to a person. Read the diff, run the eval
//    (npm run evals), then accept the new wording with `npm run test:update`.
import { describe, expect, it } from "vitest";
import { rpc } from "./helpers";

interface Tool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Schema;
  outputSchema?: Schema;
  annotations?: Record<string, boolean>;
  _meta?: Record<string, unknown>;
}
interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  enum?: unknown[];
  const?: unknown;
  maxLength?: number;
  pattern?: string;
  format?: string;
  maximum?: number;
  maxItems?: number;
  maxProperties?: number;
  required?: string[];
  [key: string]: unknown;
}

// The model never chooses which company or person it acts for: both come from
// the verified token (step 07). A property with one of these names would let
// it try.
const IDENTITY = /^(org|organization|company|tenant|user|member)(_?id)?$/i;

// Every input a model fills in, with the path to it, walking into objects,
// arrays and unions.
function* inputs(schema: Schema, path: string): Generator<[string, Schema]> {
  for (const branch of schema.anyOf ?? []) yield* inputs(branch, path);
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    yield [`${path}.${key}`, child];
    yield* inputs(child, `${path}.${key}`);
  }
  if (schema.items) yield* inputs(schema.items, `${path}[]`);
}

const types = (s: Schema) => (Array.isArray(s.type) ? s.type : s.type ? [s.type] : []);

// Unbounded input is a cost and an attack surface (a 5 MB "name", a limit of
// a billion rows). Each kind of value must carry its own limit.
function unbounded(s: Schema): string | null {
  if (s.enum || "const" in s) return null;
  const t = types(s);
  if (t.includes("string") && s.maxLength === undefined && !s.pattern && !s.format) return "string with no maxLength, pattern or format";
  if ((t.includes("integer") || t.includes("number")) && s.maximum === undefined) return "number with no maximum";
  if (t.includes("array") && s.maxItems === undefined) return "array with no maxItems";
  return null;
}

const listTools = async () => (await rpc<{ tools: Tool[]; nextCursor?: string }>("tools/list")).result!;

describe("the tool contract (what the model reads)", () => {
  it("lists every tool in one page", async () => {
    const list = await listTools();
    expect(list.nextCursor).toBeUndefined();
    expect(list.tools.length).toBeGreaterThan(0);
  });

  it("every tool explains itself", async () => {
    for (const tool of (await listTools()).tools) {
      // Short descriptions are where models guess. 150 characters is about
      // two sentences: what it does and when to use it.
      expect(tool.description?.length ?? 0, tool.name).toBeGreaterThanOrEqual(150);
      expect(tool.name, tool.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
    }
  });

  it("every tool states all four annotations, and they agree with each other", async () => {
    for (const tool of (await listTools()).tools) {
      const a = tool.annotations ?? {};
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        expect(typeof a[hint], `${tool.name}.${hint}`).toBe("boolean");
      }
      // A tool that only reads can't destroy anything.
      if (a.readOnlyHint) expect(a.destructiveHint, tool.name).toBe(false);
    }
  });

  it("every destructive tool asks first (step 16 confirmations)", async () => {
    for (const tool of (await listTools()).tools.filter((t) => t.annotations?.destructiveHint)) {
      expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).toContain("confirmation_code");
    }
  });

  it("every tool returns structured content with a declared shape", async () => {
    for (const tool of (await listTools()).tools) expect(tool.outputSchema?.type, tool.name).toBe("object");
  });

  it("every input has a limit", async () => {
    const problems: string[] = [];
    for (const tool of (await listTools()).tools) {
      for (const [path, schema] of inputs(tool.inputSchema, tool.name)) {
        const problem = unbounded(schema);
        if (problem) problems.push(`${path}: ${problem}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("no tool lets the model choose a company or a person by ID", async () => {
    const offenders: string[] = [];
    for (const tool of (await listTools()).tools) {
      for (const [path] of inputs(tool.inputSchema, tool.name)) {
        if (IDENTITY.test(path.split(".").at(-1)!.replace("[]", ""))) offenders.push(path);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("matches the recorded wording (a change here means: run the eval)", async () => {
    // Everything a model reads, in the order it reads it. Output schemas are
    // left out: they shape what the tool returns, not which tool is chosen.
    const contract = (await listTools()).tools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      annotations: t.annotations,
      // Which screen, not which build of it (step 19): the address carries a
      // hash of the page, so restyling a widget changed the contract and
      // asked for an eval although the model reads nothing new.
      widget: (t._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri?.replace(/-[0-9a-f]{8}\.html$/, ".html"),
      inputSchema: t.inputSchema,
    }));
    await expect(JSON.stringify(contract, null, 2) + "\n").toMatchFileSnapshot("./__snapshots__/tools.json");
  });
});
