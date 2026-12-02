// Self-grade fix: the eval's expected screens can't drift from the tools.
// Each case that names a widget must expect a tool whose recorded contract
// shows that screen; otherwise evals/run.ts could never pass it, or (worse)
// its report would claim a screen the tool doesn't have.
import { describe, expect, it } from "vitest";
import evalCases from "../evals/cases.json";
import tools from "./__snapshots__/tools.json";

const screenOf = new Map((tools as { name: string; widget?: string | null }[]).map((t) => [t.name, /ui:\/\/stockroom\/(.+)\.html$/.exec(t.widget ?? "")?.[1] ?? null]));

describe("the eval's screens match the tool contract", () => {
  const turns = (evalCases as { cases: { id: string; turns: { expect: string[]; widget?: string }[] }[] }).cases.flatMap((c) => c.turns.map((t, i) => ({ id: `${c.id} turn ${i + 1}`, ...t })));

  it("every tool a case expects exists in the contract", () => {
    for (const t of turns) for (const tool of t.expect) expect(screenOf.has(tool), `${t.id}: ${tool}`).toBe(true);
  });

  it("every expected screen is shown by one of the tools the case expects", () => {
    const withScreen = turns.filter((t) => t.widget);
    expect(withScreen.length).toBeGreaterThanOrEqual(10);
    for (const t of withScreen) expect(t.expect.map((tool) => screenOf.get(tool)), t.id).toContain(t.widget);
  });
});
