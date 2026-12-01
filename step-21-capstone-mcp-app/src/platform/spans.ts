// Step 17: one helper for custom spans (see src/platform/telemetry.ts for why and
// where they are used). Its own file so the database helper can use it
// without importing the tool wrapper.
import { tracing } from "cloudflare:workers";

type Attributes = Record<string, string | number | boolean>;

// Runs `work` inside a span named `name`. If the work throws, the span
// records the error and the error is thrown on unchanged: tracing never
// changes what the code does.
export function span<T>(name: string, attributes: Attributes, work: () => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (s) => {
    s.setAttributes(attributes);
    try {
      return await work();
    } catch (error) {
      s.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
      throw error;
    }
  });
}

