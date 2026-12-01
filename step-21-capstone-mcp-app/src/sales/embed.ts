// Turning text into vectors (book lesson 19.13, field guide F4).
//
// One model for everything: the passages are embedded with bge-m3 when they
// are loaded, and every question is embedded with bge-m3 when it is asked.
// Each model draws its own map of meaning, so a question placed by one model
// can't be measured against passages placed by another: the distance would
// be a number with no meaning. That's why every stored vector carries the
// name of the model that made it, and search reads only that model's rows.
//
// Three embedders share one shape:
// - workersAiEmbedder: bge-m3 through the Worker's AI binding (production, npm run dev)
// - restEmbedder: bge-m3 through the Workers AI REST API (npm run embed, on your computer)
// - testEmbedder: no network, no model; a fixed word list (tests and CI)

export const EMBEDDING_DIMENSIONS = 1024;
export const BGE_M3 = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-lexicon-v1";

export interface Embedder {
  // Stored beside every vector; search filters on it.
  readonly model: string;
  embed(texts: string[]): Promise<number[][]>;
}

export class EmbeddingError extends Error {
  override name = "EmbeddingError";
}

// Fail loudly: a vector of the wrong length, or with a NaN in it, would
// either be refused by the vector(1024) column much later or, worse, be
// stored and quietly rank everything wrong.
export function checkVectors(vectors: unknown, expectedCount: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new EmbeddingError(`Expected ${expectedCount} embeddings, got ${Array.isArray(vectors) ? vectors.length : typeof vectors}.`);
  }
  vectors.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS) {
      throw new EmbeddingError(`Embedding ${i} has ${Array.isArray(v) ? v.length : "no"} numbers; this server needs exactly ${EMBEDDING_DIMENSIONS}.`);
    }
    if (!v.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new EmbeddingError(`Embedding ${i} contains a value that is not a finite number.`);
    }
    if (v.every((x) => x === 0)) {
      // Cosine distance to an all-zero vector is undefined (NaN in pgvector).
      throw new EmbeddingError(`Embedding ${i} is all zeros.`);
    }
  });
  return vectors as number[][];
}

// bge-m3 takes a list of texts per call. Cloudflare states no maximum, so we
// send small batches to keep each request modest.
const BATCH = 32;

async function inBatches(texts: string[], run: (batch: string[]) => Promise<unknown>): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.some((t) => t.trim().length === 0)) throw new EmbeddingError("Can't embed an empty text.");
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    out.push(...checkVectors(await run(batch), batch.length));
  }
  return out;
}

// In the Worker: env.AI.run. The reply is { shape: [n, 1024], data: [[...], ...] }.
export function workersAiEmbedder(ai: Ai): Embedder {
  return {
    model: BGE_M3,
    embed: (texts) =>
      inBatches(texts, async (batch) => {
        const reply = (await ai.run(BGE_M3, { text: batch })) as { data?: unknown };
        return reply.data;
      }),
  };
}

// On your computer (npm run embed, the eval): the same model over HTTPS.
// Needs a Cloudflare API token with the Workers AI permission.
export function restEmbedder(accountId: string, apiToken: string, fetchFn: typeof fetch = fetch): Embedder {
  return {
    model: BGE_M3,
    embed: (texts) =>
      inBatches(texts, async (batch) => {
        const response = await fetchFn(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${BGE_M3}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ text: batch }),
        });
        const body = (await response.json().catch(() => null)) as { success?: boolean; result?: { data?: unknown }; errors?: { message?: string }[] } | null;
        if (!response.ok || !body?.success) {
          // Never echo the token; the status and Cloudflare's message are enough.
          throw new EmbeddingError(`Workers AI REST call failed (${response.status}): ${body?.errors?.map((e) => e.message).join("; ") || "no details"}`);
        }
        return body.result?.data;
      }),
  };
}

// ---------------------------------------------------------------------------
// The test embedder (the book's "test-lexicon-v1" idea, written for this
// server's policies and catalog). NOT a model: it knows a fixed list of
// topics, each a handful of word stems, and gives a text one number per
// topic it mentions. So "money off for a first-time buyer" and the
// new-customer discount rule share the topics "discount" and "new customer"
// and come out close, while "employee parking" shares nothing and comes out
// far. That is enough to test the wiring (company scoping, citations, the
// threshold, abstaining) with no network. It says nothing about how good
// bge-m3 is; the question set measures that on real vectors.
//
// Dimensions 0..TOPICS-1 are the topics. Every other word lands in one of
// the remaining dimensions by a fixed hash, at a lower weight, so exact word
// matches (a SKU, a name) still count a little.
const TOPICS: string[][] = [
  ["discount", "off", "percent", "%", "cheaper", "reduc", "markdown", "rebate"], // 0 discount
  ["new", "first", "first-time", "newcomer", "onboard"], // 1 new customer
  ["customer", "buyer", "client", "account", "shop", "retailer"], // 2 customer
  ["manager", "approv", "sign-off", "authori", "permission", "escalat"], // 3 approval
  ["return", "send back", "sent back"], // 4 return
  ["refund", "money back", "reimburs", "credit note"], // 5 refund
  ["open", "unseal", "used", "seal", "packag"], // 6 opened goods
  ["damag", "broken", "faulty", "defect", "spoil", "expired", "leak"], // 7 damaged
  ["day", "week", "month", "within", "deadline", "late", "overdue"], // 8 time limit
  ["credit", "terms", "net", "pay later", "owe"], // 9 credit terms
  ["pay", "payment", "invoice", "bill", "cash", "transfer", "cheque"], // 10 payment
  ["limit", "maximum", "max", "cap", "up to", "at most", "ceiling"], // 11 limit
  ["bulk", "volume", "large", "quantity", "carton", "wholesale"], // 12 bulk
  ["order", "purchase"], // 13 order
  ["deliver", "ship", "freight", "transport"], // 14 delivery
  ["interest", "penalty", "fee", "surcharge", "charge"], // 15 late fee
  ["wash", "dishwash", "clean", "detergent", "soap", "laundry", "stain"], // 16 cleaning
  ["dish", "pan", "pot", "grease", "greasy", "utensil", "kitchen"], // 17 dishes
  ["flour", "atta", "wheat", "bread", "roti", "chapati"], // 18 flour
  ["oil", "ghee", "cooking fat", "frying", "fry", "canola", "banaspati"], // 19 cooking fat
  ["daal", "dal", "lentil", "pulse", "masoor", "chana"], // 20 lentils
  ["rice", "basmati", "biryani"], // 21 rice
  ["sugar", "sweet", "chini"], // 22 sugar
  ["tea", "chai", "drink", "beverage"], // 23 tea
  ["spice", "masala", "salt", "chilli", "pepper", "season"], // 24 spices
  ["cold", "chill", "fridge", "frozen", "refrigerat"], // 25 cold storage
  ["breakfast", "morning"], // 26 breakfast
];
const HASH_WEIGHT = 0.4;

function stableHash(word: string): number {
  // FNV-1a: tiny, deterministic, same result in every runtime.
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function lexiconVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const lower = ` ${text.toLowerCase()} `;
  const words = lower.match(/[a-z0-9%][a-z0-9%-]*/g) ?? [];
  const matchedWord = new Set<string>();
  TOPICS.forEach((stems, topic) => {
    for (const stem of stems) {
      // Multi-word stems ("money back") match the phrase. Longer stems match
      // the start of a word, so "approv" covers approve, approval, approved.
      // Short ones (tea, off, pan) must be the whole word or its plural, so
      // "team" isn't tea and "offer" isn't off.
      const matches = (w: string) => (stem.length <= 3 ? w === stem || w === `${stem}s` : w.startsWith(stem));
      const hit = stem.includes(" ") ? lower.includes(` ${stem}`) : words.some((w) => matches(w) && (matchedWord.add(w), true));
      if (hit) {
        v[topic] = 1;
        break;
      }
    }
  });
  for (const w of words) {
    if (matchedWord.has(w) || w.length < 3) continue;
    const dim = TOPICS.length + (stableHash(w) % (EMBEDDING_DIMENSIONS - TOPICS.length));
    v[dim] = (v[dim] ?? 0) + HASH_WEIGHT;
  }
  // A text with no words at all would be all zeros; checkVectors refuses that.
  const norm = Math.hypot(...v);
  return norm === 0 ? v : v.map((x) => x / norm);
}

export const testEmbedder: Embedder = {
  model: TEST_MODEL,
  embed: (texts) => inBatches(texts, async (batch) => batch.map(lexiconVector)),
};

// The Worker picks its embedder from the EMBEDDINGS var: "test" in the
// tests (vitest.config.ts), "workers-ai" everywhere else (wrangler.jsonc).
export function embedderFor(env: { EMBEDDINGS?: string; AI?: Ai }): Embedder {
  if (env.EMBEDDINGS === "test") return testEmbedder;
  if (!env.AI) throw new EmbeddingError("The AI binding is missing; add \"ai\": { \"binding\": \"AI\" } to wrangler.jsonc.");
  return workersAiEmbedder(env.AI);
}

// pgvector reads a vector from text like '[0.1,0.2,...]'. Parameters are sent
// as text, then cast with ::vector in the SQL.
export function toPgVector(v: number[]): string {
  return `[${v.join(",")}]`;
}
