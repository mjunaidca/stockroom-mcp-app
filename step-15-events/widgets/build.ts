// Builds every chat widget (MCP Apps, Step 09) into ONE self-contained HTML
// file: the React code, the CSS and everything they import are inlined into
// the page, so it needs nothing from the network. The Worker serves that file
// as a ui:// resource, and Claude or ChatGPT draws it in a sandboxed frame.
//
//   npm run build:widgets
//
// Why one file per widget (Muhammad's picks 1A and 2A, DISCUSSION.md): the
// host loads the page from our MCP server, not from a web address, so a page
// that fetched its scripts from somewhere would need that domain allowed in
// every host's content security policy. Inlined, there is nothing to allow.
//
// Each folder in widgets/ with an index.html is one widget (widgets/shared/
// has none: it holds code the widgets share). Output, git-ignored:
//   widgets/dist/<name>.html     the page
//   widgets/dist/manifest.json   { "<name>": { "version": "<8 hex>" } }
// The version is a hash of the page's contents. The Worker puts it in the
// widget's ui:// address (pick 7A), so a changed widget gets a new address
// and no host can keep showing a stale copy.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const out = join(here, "dist");

// A page bigger than this is a sign something heavy slipped in (a chart
// library, an icon set). Hosts load it on every render, and the Worker carries
// every widget in its own bundle, so keep each one small.
// Measured floor (prompt 3): an empty widget is already ~450 KB (~130 KB
// gzipped), because React and the ext-apps SDK (which validates every host
// message with zod) are inlined into each page. 600 KB leaves room for the
// real screens, not for a library.
const MAX_BYTES = 600_000;

const names = readdirSync(here, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(here, d.name, "index.html")))
  .map((d) => d.name)
  .sort();

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const manifest: Record<string, { version: string; bytes: number }> = {};

for (const name of names) {
  const tmp = join(out, `.tmp-${name}`);
  // One build per widget: inlining everything into one page needs a single
  // entry, so the widgets can't share one Vite build.
  await build({
    configFile: false,
    root: join(here, name),
    logLevel: "warn",
    plugins: [react(), tailwindcss(), viteSingleFile()],
    build: { outDir: tmp, emptyOutDir: true },
  });
  const html = readFileSync(join(tmp, "index.html"), "utf8");
  // The point of the whole build: no script or stylesheet from elsewhere.
  if (/<script[^>]+src=|<link[^>]+rel="stylesheet"/i.test(html)) {
    throw new Error(`${name}: the page still loads a file from outside itself; it must be self-contained.`);
  }
  const bytes = Buffer.byteLength(html);
  if (bytes > MAX_BYTES) throw new Error(`${name}: ${bytes} bytes, over the ${MAX_BYTES}-byte budget.`);
  renameSync(join(tmp, "index.html"), join(out, `${name}.html`));
  rmSync(tmp, { recursive: true, force: true });
  manifest[name] = { version: createHash("sha256").update(html).digest("hex").slice(0, 8), bytes };
  console.log(`widget ${name}: ${(bytes / 1024).toFixed(0)} KB, version ${manifest[name].version}`);
}

writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
