/// <reference types="vite/client" />
// Step 21: the one dependency rule of the reorganised code.
//
//   src/platform/  sign-in, tenant context, database access, confirmations,
//                  audit, telemetry, plans and billing: what ANY Stockroom
//                  product needs.
//   src/sales/     (and later src/inventory/) one product's tools, data and
//                  screens.
//   src/index.ts   the composition root: the ONLY file that imports both and
//                  wires them together.
//
// The rule: nothing under src/platform/ imports from outside src/platform/.
// If it did, the platform would depend on one product, and deleting or
// replacing that product would break sign-in or tenancy. A rule nobody checks
// decays, so this test checks it on every run.
//
// How: Vite reads every platform file as text at build time (import.meta.glob
// with ?raw), so this runs in the Workers runtime without a file system.
import { describe, expect, it } from "vitest";

const platformSources = import.meta.glob<string>("../src/platform/**/*.ts", { query: "?raw", import: "default", eager: true });

// Every relative module specifier in a file: `from "./x"`, `import "./x"`,
// `import("./x")` and `export ... from "./x"`. Package imports ("zod") are allowed.
function relativeImports(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g)) found.push(m[1]);
  return found;
}

// Resolves "../db" seen in "../src/platform/billing/usage.ts" to "src/platform/db".
function resolve(fromGlobKey: string, specifier: string): string {
  const parts = fromGlobKey.replace(/^\.\.\//, "").split("/");
  parts.pop(); // the file name
  for (const piece of specifier.split("?")[0].split("/")) {
    if (piece === "..") parts.pop();
    else if (piece !== ".") parts.push(piece);
  }
  return parts.join("/");
}

function violations(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, source] of Object.entries(files)) {
    for (const specifier of relativeImports(source)) {
      const target = resolve(file, specifier);
      if (!target.startsWith("src/platform/")) out.push(`${file.replace(/^\.\.\//, "")} imports "${specifier}" (${target})`);
    }
  }
  return out;
}

describe("platform boundary", () => {
  it("finds the platform files (so the check below can't pass by reading nothing)", () => {
    expect(Object.keys(platformSources).length).toBeGreaterThan(10);
  });

  it("no file under src/platform/ imports from outside src/platform/", () => {
    expect(violations(platformSources)).toEqual([]);
  });

  it("the checker itself catches a platform file that imports product code", () => {
    const fake = {
      "../src/platform/billing/fake.ts": 'import { x } from "../../sales/orders";\nimport { y } from "../db";\nimport { z } from "zod";',
      "../src/platform/fake.ts": 'const m = await import("../index");',
    };
    expect(violations(fake)).toEqual([
      'src/platform/billing/fake.ts imports "../../sales/orders" (src/sales/orders)',
      'src/platform/fake.ts imports "../index" (src/index)',
    ]);
  });
});
