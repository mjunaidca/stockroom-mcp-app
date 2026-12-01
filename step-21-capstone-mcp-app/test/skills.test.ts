// Step 10: Skills over MCP. The shared monthly-sales-review skill as a client
// sees it: listed, fetched, read file by file, and checked the way a host
// checks it before loading (every file's digest and size must match).
import { describe, expect, it } from "vitest";
import { modernRpc, rpc } from "./helpers";
import { newUser } from "./users";
import { SOURCE_NAMES } from "../src/sales/dashboard";
import reviewSkill from "../skills/monthly-sales-review/SKILL.md?raw";
import reviewWidgets from "../skills/monthly-sales-review/references/widgets.md?raw";

interface Entry {
  uri: string;
  frontmatter: { name: string; description: string };
  resources: { uri: string; digest: string; size: number }[];
}
const REVIEW = "skill://stockroom/monthly-sales-review/SKILL.md";

async function sha256(text: string) {
  const bytes = new TextEncoder().encode(text);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { digest: `sha256:${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}`, size: bytes.byteLength };
}

const listSkills = async (as?: Awaited<ReturnType<typeof newUser>>) =>
  (await modernRpc<{ skills: Entry[]; ttlMs: number; cacheScope: string }>("skills/list", {}, as)).result!;

describe("the shared monthly-sales-review skill", () => {
  it("is listed with its name, description and every file, and the list is private", async () => {
    const list = await listSkills();
    const review = list.skills.find((s) => s.uri === REVIEW);
    expect(review?.frontmatter.name).toBe("monthly-sales-review");
    expect(review?.frontmatter.description).toMatch(/monthly sales review/i);
    expect(review?.resources.map((r) => r.uri).sort()).toEqual([REVIEW, "skill://stockroom/monthly-sales-review/references/widgets.md"]);
    // Who asks decides what is listed (the playbook, prompt 5), so no shared
    // cache may keep it.
    expect(list.cacheScope).toBe("private");
    expect(list.ttlMs).toBe(0);
  });

  it("is the same for every company", async () => {
    const other = await newUser("skills-other");
    const mine = (await listSkills()).skills.find((s) => s.uri === REVIEW);
    const theirs = (await listSkills(other)).skills.find((s) => s.uri === REVIEW);
    expect(theirs).toEqual(mine);
  });

  it("skills/get returns the same entry, and an unknown skill is an error", async () => {
    const listed = (await listSkills()).skills.find((s) => s.uri === REVIEW);
    const got = await modernRpc<{ skill: Entry; cacheScope: string }>("skills/get", { uri: REVIEW });
    expect(got.result?.skill).toEqual(listed);
    expect(got.result?.cacheScope).toBe("private");
    const unknown = await rpc("skills/get", { uri: "skill://stockroom/no-such-skill/SKILL.md" });
    expect(unknown.error?.code).toBe(-32602);
  });

  it("every file reads back with the digest and size the listing promised", async () => {
    const entry = (await listSkills()).skills.find((s) => s.uri === REVIEW)!;
    for (const file of entry.resources) {
      const read = await rpc<{ contents: { uri: string; text: string }[] }>("resources/read", { uri: file.uri });
      const text = read.result!.contents[0]!.text;
      expect(await sha256(text), file.uri).toEqual({ digest: file.digest, size: file.size });
    }
    // And the files served are the ones in the step folder, byte for byte.
    expect((await sha256(reviewSkill)).digest).toBe(entry.resources.find((r) => r.uri === REVIEW)!.digest);
  });

  it("names only tools this server has", async () => {
    const tools = new Set(((await rpc<{ tools: { name: string }[] }>("tools/list")).result?.tools ?? []).map((t) => t.name));
    // Every `snake_case_name` in backticks that is not a parameter value.
    const named = new Set([...(reviewSkill + reviewWidgets).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]!));
    // Step 19: dashboard source names (show_sales_dashboard panels) are values too.
    const values = new Set(["lapsed_customers", "unsold_products", "group_by", ...SOURCE_NAMES]);
    const toolNames = [...named].filter((n) => !values.has(n));
    expect(toolNames.length).toBeGreaterThan(4);
    for (const name of toolNames) expect(tools.has(name), name).toBe(true);
  });

  it("keeps skill files out of resources/list", async () => {
    const listed = ((await rpc<{ resources: { uri: string }[] }>("resources/list")).result?.resources ?? []).map((r) => r.uri);
    expect(listed.some((uri) => uri.startsWith("skill://"))).toBe(false);
  });
});
