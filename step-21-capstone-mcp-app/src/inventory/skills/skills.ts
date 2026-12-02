// Step 21: Skills over MCP (the Step 10 pattern): know-how the model loads
// only when a task needs it, served next to the tools it describes.
//
//   weekly-reorder-review  shared: the same file for every company
//   company-playbook       per company: that company's own buying playbook,
//                          listed and served only to its members
//
// Rules stay in code (the approval limit, pack rounding, staff limits);
// judgment goes in skills (how to walk an owner through a review, which
// supplier the company prefers). The skill files are Markdown in skills/ in
// this step folder, bundled by Vite's ?raw at build time.
//
// The SDK does the protocol (skills/list, skills/get, resources/read of
// skill:// files, the capability). We give it a SkillSource built for ONE
// request's caller, inside createServer, so the playbook is answered from the
// tenant context and never from anything the client sends.
//
// Client support: Claude reads skills (Beta); ChatGPT doesn't request them
// yet. The fallback is the tools themselves: review_reorders works alone,
// and get_company_playbook returns the playbook as a tool result.
import type { ServerContext } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "../../platform/tenant";
import { getPlaybook, isEmpty, renderPlaybookSkill } from "./playbook";
import reviewSkill from "../../../skills/weekly-reorder-review/SKILL.md?raw";

export const SKILL_ROOT = "skill://stockroom/";

const SHARED: Record<string, Record<string, string>> = {
  "weekly-reorder-review": { "SKILL.md": reviewSkill },
};

interface Served {
  skill: Skill;
  files: Map<string, string>;
}

// skillEntry computes each file's digest and size and checks the frontmatter;
// the host's approval is bound to those digests.
async function build(name: string, files: Record<string, string>): Promise<Served> {
  const skill = await skillEntry(`stockroom/${name}`, files);
  return { skill, files: new Map(Object.entries(files).map(([path, text]) => [`${SKILL_ROOT}${name}/${path}`, text])) };
}

// The shared entries depend only on files compiled into the Worker, never on a
// caller, so building them once per isolate is safe (a constant, no request data).
let shared: Promise<Served[]> | undefined;
const sharedSkills = () => (shared ??= Promise.all(Object.entries(SHARED).map(([name, files]) => build(name, files))));

// The shared skill, plus the caller's OWN company's playbook if it has one.
// The playbook's address is the same for every company, so no company id is
// anywhere a client could change it.
async function skillsFor(tenant: TenantContext): Promise<Served[]> {
  const [common, playbook] = await Promise.all([sharedSkills(), getPlaybook(tenant)]);
  if (isEmpty(playbook)) return common;
  return [...common, await build("company-playbook", { "SKILL.md": renderPlaybookSkill(playbook) })];
}

export function skillsExtension(tenant: TenantContext): SkillsExtension {
  const source: SkillSource = {
    async list(_params, _ctx: ServerContext) {
      return { skills: (await skillsFor(tenant)).map((s) => s.skill) };
    },
    async get(uri) {
      return (await skillsFor(tenant)).find((s) => s.skill.uri === uri)?.skill;
    },
    async read(uri) {
      for (const s of await skillsFor(tenant)) {
        const text = s.files.get(uri);
        if (text !== undefined) return { text, mimeType: "text/markdown" };
      }
      return undefined;
    },
  };
  return new SkillsExtension({
    source,
    baseUri: SKILL_ROOT,
    // What the list says depends on who asks (the playbook), so no shared
    // cache may keep it (AGENTS.md: cacheScope private for per-caller lists).
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
}
