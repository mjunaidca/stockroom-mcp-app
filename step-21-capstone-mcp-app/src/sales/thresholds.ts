// The search settings, in a file of their own with no database code, so the
// retrieval eval (evals/retrieval.ts, in Node) uses exactly the numbers the
// Worker uses.
import { BGE_M3, TEST_MODEL } from "./embed.ts";

// The lowest similarity (1 - cosine distance) that counts as an answer, PER
// MODEL, because each model has its own scale: the test embedder gives an
// unrelated question 0, bge-m3 gives it about 0.4. bge-m3 started at the
// book's 0.5; the question set (evals/retrieval.json, with 10 off-topic
// questions) showed off-topic scores up to 0.518 and right answers from
// 0.565, so it is set to 0.54, the middle of that gap (2026-11-30). The gap is
// narrow: a re-ranker is the next thing to measure if it must widen.
export const THRESHOLDS: Record<string, number> = {
  [BGE_M3]: 0.54,
  [TEST_MODEL]: 0.3,
};

export const POLICY_RESULTS = 3;

export function thresholdFor(model: string): number {
  const t = THRESHOLDS[model];
  if (t === undefined) throw new Error(`No search threshold is set for the model ${model}.`);
  return t;
}

