// Step 18: a quick live check of a deployed server, run by CI right after
// each deploy (staging, then production). It needs no sign-in, so it holds
// no secret; it proves the new version is up, is the server we meant, and
// still refuses what it must.
//
//   node scripts/smoke.ts https://stockroom-inventory-staging.mjunaidca.workers.dev
//
// It does NOT prove a signed-in tool call works: the full suite (cross-tenant
// included) runs on this same commit before any deploy, and the manual pass
// (evals/manual-pass.md) covers the live tools.
//
// With EXPECT_BUILD set (CI sets the commit), it also checks /version: the
// server answering is the commit that was just deployed, not an older one.
const base = process.argv[2]?.replace(/\/$/, "");
if (!base) throw new Error("usage: node scripts/smoke.ts <https://server>");

const checks: [string, () => Promise<boolean>][] = [
  [
    "/mcp without a token answers 401 and points at THIS server's metadata",
    async () => {
      const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      return res.status === 401 && (res.headers.get("www-authenticate") ?? "").includes(`${base}/.well-known/oauth-protected-resource`);
    },
  ],
  [
    "protected resource metadata names this server (tokens for another environment are refused)",
    async () => {
      const meta = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as { resource?: string; authorization_servers?: string[] };
      return meta.resource === `${base}/mcp` && meta.authorization_servers?.[0] === `${base}/api/auth`;
    },
  ],
  [
    "a web page from another site is refused (403, Origin check)",
    async () => (await fetch(`${base}/mcp`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" })).status === 403,
  ],
  ...(process.env.EXPECT_BUILD
    ? [
        [
          `the live version is the commit just deployed (${process.env.EXPECT_BUILD})`,
          async () => ((await (await fetch(`${base}/version`)).json()) as { build?: string }).build === process.env.EXPECT_BUILD,
        ] as [string, () => Promise<boolean>],
      ]
    : []),
  [
    "the sign-in page loads",
    async () => {
      const res = await fetch(`${base}/sign-in`);
      return res.ok && (res.headers.get("content-type") ?? "").includes("text/html");
    },
  ],
];

let failed = 0;
for (const [name, check] of checks) {
  // A brand-new hostname can take a moment to answer (step 18 saw one 404),
  // so each check gets three tries, 10 seconds apart. The version check gets
  // up to 2 minutes: a new version can take longer than 20 seconds to reach
  // every Cloudflare location (CI run 46811216879 failed on exactly that,
  // and staging answered with the new commit a minute later).
  const tries = name.startsWith("the live version") ? 12 : 3;
  let ok = false;
  for (let attempt = 1; attempt <= tries && !ok; attempt++) {
    ok = await check().catch(() => false);
    if (!ok && attempt < tries) await new Promise((r) => setTimeout(r, 10_000));
  }
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed++;
}
process.exit(failed ? 1 : 0);
