// Skills over MCP (Step 10): packaged know-how the model loads only when a
// task needs it, served next to the tools it describes.
//
// The skill files are Markdown in skills/<name>/ in this step folder, so git
// versions them with the tools, and Vite's ?raw bundles them into the Worker
// at build time. Nothing is read from disk or a bucket at run time.
//
// The SDK does the protocol (skills/list, skills/get, resources/read of
// skill:// files, the capability). We give it a SkillSource: three functions
// that answer for ONE request's caller. It is built per request, inside
// createServer, so the per-company playbook is answered from the
// tenant context and never from anything the client sends.
import type { ServerContext } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "../platform/tenant";
import { getPlaybook, isEmpty, renderPlaybookSkill } from "./playbook";
import reviewSkill from "../../skills/monthly-sales-review/SKILL.md?raw";
import reviewWidgets from "../../skills/monthly-sales-review/references/widgets.md?raw";

// Every skill this server serves starts with this. The last part of a skill's
// path must equal its frontmatter name (spec), so the address is
// skill://stockroom/<name>/SKILL.md.
export const SKILL_ROOT = "skill://stockroom/";

// The shared skills: the same files for every company, holding no company's
// data. Keys are paths inside each skill's folder.
const SHARED: Record<string, Record<string, string>> = {
  "monthly-sales-review": {
    "SKILL.md": reviewSkill,
    "references/widgets.md": reviewWidgets,
  },
};

interface Served {
  skill: Skill;
  // URI -> file text, for resources/read.
  files: Map<string, string>;
}

// skillEntry computes each file's sha256 digest and size and checks the
// frontmatter. The host's approval is bound to those digests, so changing one
// byte of a SKILL.md means the user is asked again.
async function build(name: string, files: Record<string, string>): Promise<Served> {
  const skill = await skillEntry(`stockroom/${name}`, files);
  const byUri = new Map(Object.entries(files).map(([path, text]) => [`${SKILL_ROOT}${name}/${path}`, text]));
  return { skill, files: byUri };
}

// The shared entries depend only on files compiled into the Worker, never on
// a caller, so building them once per isolate and reusing the result is safe
// (it is the same as a constant; no request data is kept between requests).
let shared: Promise<Served[]> | undefined;
const sharedSkills = () => (shared ??= Promise.all(Object.entries(SHARED).map(([name, files]) => build(name, files))));

// The skills one caller may see: the shared ones, plus their OWN company's
// playbook if it has one (Muhammad's pick D1: no playbook, nothing listed).
// The company comes from the tenant context, from the verified token; the
// playbook's address is the same for every company (pick C1), so there is no
// company ID anywhere a client could change. Read on every call, no cache
// (pick L1): after an edit the very next list shows the new digest.
async function skillsFor(tenant: TenantContext): Promise<Served[]> {
  const [shared, playbook] = await Promise.all([sharedSkills(), getPlaybook(tenant)]);
  if (isEmpty(playbook)) return shared;
  return [...shared, await build("company-playbook", { "SKILL.md": renderPlaybookSkill(playbook) })];
}

export function skillsExtension(tenant: TenantContext): SkillsExtension {
  const source: SkillSource = {
    // A handful of skills: one page, no cursor.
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
      return undefined; // the SDK answers "resource not found"
    },
    // No listResources: skill files stay out of resources/list. A client
    // finds skills through skills/list, and the spec says a host must not
    // treat a resource as a skill just because of its skill:// address.
  };
  return new SkillsExtension({
    source,
    baseUri: SKILL_ROOT,
    // What the list and files say depends on who asks (the playbook), so no
    // shared cache may keep them, and no client may reuse them without
    // asking again (ttl 0). These are the SDK's defaults, stated on purpose.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
}
