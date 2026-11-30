// Step 09: the widget build's promises, checked on what the Worker really
// bundles (src/widgets.ts), not on the source files.
import { describe, expect, it } from "vitest";
import { widgets } from "../src/widgets";

describe("built widgets", () => {
  it("has the orders table", () => {
    expect(widgets.map((w) => w.name)).toContain("orders-table");
  });

  for (const w of widgets) {
    it(`${w.name} is one self-contained page`, () => {
      expect(w.html).toMatch(/^<!doctype html>/i);
      // No script or stylesheet loaded from anywhere else: the host's sandbox
      // would block it (no CSP domains declared), and it would be a way for
      // the page to change after review.
      expect(w.html).not.toMatch(/<script[^>]+src=/i);
      expect(w.html).not.toMatch(/<link[^>]+rel="stylesheet"/i);
      expect(w.html).toContain("<script");
    });

    it(`${w.name} has a versioned ui:// address`, () => {
      expect(w.uri).toMatch(new RegExp(`^ui://stockroom/${w.name}-[0-9a-f]{8}\\.html$`));
    });
  }
});
