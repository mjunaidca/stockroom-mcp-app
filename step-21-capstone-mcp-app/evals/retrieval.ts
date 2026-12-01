// The retrieval eval (book lesson 19.16): runs every question in
// evals/retrieval.json against that company's policies and reports
//   found in top three   answerable questions whose expected passage is
//                        among the top three passages above the threshold
//   abstained correctly  off-topic questions that returned nothing
// It exits with an error unless every question passes, so CI fails the build
// when a change (a new threshold, a new splitter, a new model) makes
// retrieval worse.
//
//   npm run eval:retrieval                 recorded bge-m3 vectors, no network (CI)
//   npm run eval:retrieval -- --record     embed with real bge-m3 first and save the
//                                          vectors (needs WORKERS_AI_ACCOUNT_ID and
//                                          WORKERS_AI_API_TOKEN in .env)
//   npm run eval:retrieval -- --model test the test embedder instead (shows how
//                                          little the stand-in says about quality)
//
// Why recorded vectors: CI should measure the REAL model without calling it
// (no network, no secret in GitHub, no cost, and the same numbers every run).
// The fixture holds one vector per exact text, keyed by a hash of the text, so
// changing a policy or a question makes the eval stop with "re-record",
// instead of quietly measuring old text.
//
// It ranks in memory with the same cosine maths pgvector uses, the same
// splitter, the same "Title: rule" text and the same threshold as the
// Worker (src/sales/policies.ts, src/sales/thresholds.ts). The database side of search
// (company scoping, row-level security) is covered by the tests instead.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCT_DESCRIPTIONS } from "../db/product-descriptions.ts";
import { BGE_M3, type Embedder, restEmbedder, testEmbedder } from "../src/sales/embed.ts";
import { splitPolicy, textToEmbed } from "../src/sales/policies.ts";
import { POLICY_RESULTS, thresholdFor } from "../src/sales/thresholds.ts";

type Expect = { document: string; line: number } | "abstain";
interface QuestionSet {
  policies: { company: string; questions: { id: string; question: string; expect: Expect }[] }[];
  productCodes: { questions: { id: string; question: string; expect: string }[] };
}

const root = join(import.meta.dirname, "..");
const FIXTURE = join(import.meta.dirname, "fixtures", "bge-m3.json");
const set = JSON.parse(await readFile(join(import.meta.dirname, "retrieval.json"), "utf8")) as QuestionSet;
const record = process.argv.includes("--record");
const useTest = process.argv.includes("--model") && process.argv[process.argv.indexOf("--model") + 1] === "test";

// ---- the texts: every passage of every company, every question, every product
interface Passage { company: string; document: string; line: number; text: string }
const passages: Passage[] = [];
for (const company of set.policies.map((p) => p.company)) {
  const dir = join(root, "policies", company);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".md")).sort()) {
    const { title, passages: ps } = splitPolicy(await readFile(join(dir, file), "utf8"));
    for (const p of ps) passages.push({ company, document: file.replace(/\.md$/, ""), line: p.line, text: textToEmbed(title, p.content) });
  }
}
const products = Object.entries(PRODUCT_DESCRIPTIONS).map(([sku, description]) => ({ sku, text: description }));
const allTexts = [
  ...passages.map((p) => p.text),
  ...set.policies.flatMap((p) => p.questions.map((q) => q.question)),
  ...products.map((p) => p.text),
  ...set.productCodes.questions.map((q) => q.question),
];

// ---- vectors: from the fixture, or freshly embedded
const key = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const toB64 = (v: number[]) => Buffer.from(new Float32Array(v).buffer).toString("base64");
const fromB64 = (s: string) => Array.from(new Float32Array(new Uint8Array(Buffer.from(s, "base64")).buffer));

let model: string;
const vectors = new Map<string, number[]>();
if (useTest) {
  model = testEmbedder.model;
  const vs = await testEmbedder.embed(allTexts);
  allTexts.forEach((t, i) => vectors.set(t, vs[i]!));
} else {
  model = BGE_M3;
  const fixture: { model: string; vectors: Record<string, string> } = existsSync(FIXTURE)
    ? JSON.parse(await readFile(FIXTURE, "utf8"))
    : { model: BGE_M3, vectors: {} };
  if (record) {
    const accountId = process.env.WORKERS_AI_ACCOUNT_ID;
    const token = process.env.WORKERS_AI_API_TOKEN;
    if (!accountId || !token) throw new Error("--record needs WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .env.");
    const embedder: Embedder = restEmbedder(accountId, token);
    const unique = [...new Set(allTexts)];
    const vs = await embedder.embed(unique);
    // Keep only what the current texts need, so the file never grows stale.
    fixture.vectors = Object.fromEntries(unique.map((t, i) => [key(t), toB64(vs[i]!)]));
    await writeFile(FIXTURE, JSON.stringify(fixture, null, 0) + "\n");
    console.log(`recorded ${unique.length} bge-m3 vectors to evals/fixtures/bge-m3.json`);
  }
  const missing = allTexts.filter((t) => !fixture.vectors[key(t)]);
  if (missing.length) {
    console.error(`${missing.length} texts have no recorded vector (a policy or question changed). Run: npm run eval:retrieval -- --record`);
    for (const t of missing.slice(0, 5)) console.error(`  - ${t}`);
    process.exit(1);
  }
  for (const t of allTexts) vectors.set(t, fromB64(fixture.vectors[key(t)]!));
}

// ---- search, exactly as the Worker does it, but in memory
const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; na += a[i]! ** 2; nb += b[i]! ** 2; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
};
const rank = (question: string, company: string) =>
  passages
    .filter((p) => p.company === company)
    .map((p) => ({ ...p, similarity: cosine(vectors.get(question)!, vectors.get(p.text)!) }))
    .sort((x, y) => y.similarity - x.similarity)
    .slice(0, POLICY_RESULTS);

function score(threshold: number) {
  const rows = set.policies.flatMap(({ company, questions }) =>
    questions.map((q) => {
      const top = rank(q.question, company);
      const kept = top.filter((p) => p.similarity >= threshold);
      const pass = q.expect === "abstain" ? kept.length === 0 : kept.some((p) => p.document === (q.expect as { document: string }).document && p.line === (q.expect as { line: number }).line);
      return { id: q.id, expect: q.expect, top, kept, pass };
    }),
  );
  const answerable = rows.filter((r) => r.expect !== "abstain");
  const offTopic = rows.filter((r) => r.expect === "abstain");
  return { rows, found: answerable.filter((r) => r.pass).length, answerable: answerable.length, abstained: offTopic.filter((r) => r.pass).length, offTopic: offTopic.length };
}

const threshold = thresholdFor(model);
const result = score(threshold);
const fmt = (n: number) => n.toFixed(3);
console.log(`\nRetrieval eval, ${model}, threshold ${threshold}\n`);
for (const r of result.rows) {
  const want = r.expect === "abstain" ? "abstain" : `${r.expect.document}:${r.expect.line}`;
  const got = r.kept.length ? r.kept.map((p) => `${p.document}:${p.line} ${fmt(p.similarity)}`).join(", ") : `abstained (closest ${fmt(r.top[0]!.similarity)})`;
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.id.padEnd(8)} want ${want.padEnd(16)} got ${got}`);
}
console.log(`\nfound in top three:   ${result.found}/${result.answerable}`);
console.log(`abstained correctly:  ${result.abstained}/${result.offTopic}`);

// The margin: the lowest score of a correct passage against the highest
// score of anything returned for an off-topic question. The threshold has
// to sit between the two; the wider the gap, the safer.
const lowestRight = Math.min(...result.rows.filter((r) => r.expect !== "abstain").map((r) => r.top.find((p) => p.document === (r.expect as { document: string }).document && p.line === (r.expect as { line: number }).line)?.similarity ?? 0));
const highestWrong = Math.max(...result.rows.filter((r) => r.expect === "abstain").map((r) => r.top[0]!.similarity));
console.log(`lowest correct passage ${fmt(lowestRight)}, highest off-topic ${fmt(highestWrong)}: a threshold between them passes both.`);

if (process.argv.includes("--sweep")) {
  console.log("\nthreshold  found  abstained");
  for (let t = 0.3; t <= 0.751; t += 0.025) {
    const s = score(Math.round(t * 1000) / 1000);
    console.log(`  ${t.toFixed(3)}    ${s.found}/${s.answerable}    ${s.abstained}/${s.offTopic}`);
  }
}

if (process.argv.includes("--codes")) {
  // Search by meaning against search by words for product codes.
  console.log("\nproduct codes: meaning vs words");
  for (const q of set.productCodes.questions) {
    const byMeaning = products
      .map((p) => ({ sku: p.sku, s: cosine(vectors.get(q.question)!, vectors.get(p.text)!) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 3);
    const words: string[] = q.question.toUpperCase().match(/[A-Z0-9][A-Z0-9-]+/g) ?? [];
    const byWords = products.filter((p) => words.includes(p.sku)).map((p) => p.sku);
    console.log(`  ${q.id}: want ${q.expect}; meaning top 3 = ${byMeaning.map((x) => `${x.sku} ${fmt(x.s)}`).join(", ")}; words = ${byWords.join(", ") || "none"}`);
  }
}

if (result.found < result.answerable || result.abstained < result.offTopic) {
  console.error("\nFAILED: every answerable question must find its passage in the top three, and every off-topic question must abstain.");
  process.exit(1);
}
console.log("\nPASSED");
