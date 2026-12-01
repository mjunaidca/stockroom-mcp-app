// Step 08: the embedders and the policy splitter. No network: the real
// model is replaced by a fake AI binding, and the test embedder is plain code.
import { describe, expect, it } from "vitest";
import alphaDiscounts from "../policies/alpha/discounts.md?raw";
import { checkVectors, EMBEDDING_DIMENSIONS, EmbeddingError, lexiconVector, testEmbedder, workersAiEmbedder } from "../src/sales/embed";
import { MAX_DOCUMENT_CHARS, PolicyFormatError, splitPolicy, textToEmbed } from "../src/sales/policies";

const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
const ones = (n: number) => new Array<number>(n).fill(0.5);
// A stand-in for env.AI that answers like bge-m3 would, or wrongly.
const fakeAi = (reply: (texts: string[]) => unknown) => ({ run: async (_model: string, input: { text: string[] }) => reply(input.text) }) as unknown as Ai;

describe("checkVectors: fails loudly unless every vector has 1,024 numbers", () => {
  it("accepts the right shape", () => {
    expect(checkVectors([ones(EMBEDDING_DIMENSIONS)], 1)).toHaveLength(1);
  });
  it.each([
    ["too few vectors", [], 1],
    ["768 numbers (another model's size)", [ones(768)], 1],
    ["a NaN", [[...ones(1023), Number.NaN]], 1],
    ["all zeros", [new Array(1024).fill(0)], 1],
    ["not an array", { data: [] }, 1],
  ])("refuses %s", (_label, vectors, count) => {
    expect(() => checkVectors(vectors, count)).toThrow(EmbeddingError);
  });
});

describe("workersAiEmbedder", () => {
  it("sends the texts to bge-m3 and returns its vectors", async () => {
    const seen: string[][] = [];
    const embedder = workersAiEmbedder(fakeAi((texts) => (seen.push(texts), { shape: [texts.length, 1024], data: texts.map(() => ones(1024)) })));
    expect(embedder.model).toBe("@cf/baai/bge-m3");
    expect(await embedder.embed(["a", "b"])).toHaveLength(2);
    expect(seen).toEqual([["a", "b"]]);
  });
  it("batches long lists (32 per call)", async () => {
    let calls = 0;
    const embedder = workersAiEmbedder(fakeAi((texts) => (calls++, { data: texts.map(() => ones(1024)) })));
    expect(await embedder.embed(Array.from({ length: 70 }, (_, i) => `rule ${i}`))).toHaveLength(70);
    expect(calls).toBe(3);
  });
  it("refuses a reply of the wrong size instead of storing it", async () => {
    const embedder = workersAiEmbedder(fakeAi((texts) => ({ data: texts.map(() => ones(768)) })));
    await expect(embedder.embed(["a"])).rejects.toThrow(/exactly 1024/);
  });
  it("refuses an empty text", async () => {
    await expect(testEmbedder.embed(["  "])).rejects.toThrow(EmbeddingError);
  });
});

describe("the test embedder (not a model: a fixed word list)", () => {
  it("is deterministic and the right size", () => {
    expect(lexiconVector("discount for a new customer")).toEqual(lexiconVector("discount for a new customer"));
    expect(lexiconVector("anything")).toHaveLength(EMBEDDING_DIMENSIONS);
  });
  it("puts a question near the rule it is about, and far from an unrelated one", () => {
    const question = lexiconVector("can I give a first-time buyer 15% off?");
    const discountRule = lexiconVector(textToEmbed("Discounts", "A new customer may get a discount of at most 10% on their first order."));
    const returnsRule = lexiconVector(textToEmbed("Returns", "Unopened goods may be returned within 14 days of delivery for a full refund."));
    expect(cosine(question, discountRule)).toBeGreaterThan(0.5);
    expect(cosine(question, returnsRule)).toBeLessThan(0.2);
    expect(cosine(lexiconVector("employee parking"), discountRule)).toBe(0);
  });
  it("short stems match whole words only (team is not tea)", () => {
    expect(cosine(lexiconVector("the sales team"), lexiconVector("black tea"))).toBe(0);
  });
});

describe("splitPolicy: one passage per numbered rule, cited by its line in the file", () => {
  it("splits the Alpha discounts policy", () => {
    const { title, passages } = splitPolicy(alphaDiscounts);
    expect(title).toBe("Discounts");
    expect(passages).toHaveLength(7);
    // Line 1 is the title, 2 the owner line, 3 blank: rule 1 is on line 4.
    expect(passages[0]).toEqual({ line: 4, content: "A new customer may get a discount of at most 10% on their first order." });
    expect(passages.map((p) => p.line)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(alphaDiscounts.split("\n")[passages[3]!.line - 1]).toContain(passages[3]!.content);
  });
  it("joins a rule wrapped over several lines, and cites the line it starts on", () => {
    const text = "# Returns\n\n1. Unopened goods may be returned\n   within 14 days\n   for a full refund.\n2. Opened goods only if damaged.\n\nNotes: not a rule.";
    expect(splitPolicy(text).passages).toEqual([
      { line: 3, content: "Unopened goods may be returned within 14 days for a full refund." },
      { line: 6, content: "Opened goods only if damaged." },
    ]);
  });
  it.each([
    ["no title", "1. A rule."],
    ["no rules", "# Discounts\nSome text."],
    ["too long", `# Big\n1. ${"x".repeat(MAX_DOCUMENT_CHARS)}`],
    ["a rule that is too long", `# Big\n1. ${"x".repeat(1001)}`],
  ])("refuses a document with %s", (_label, text) => {
    expect(() => splitPolicy(text)).toThrow(PolicyFormatError);
  });
});
