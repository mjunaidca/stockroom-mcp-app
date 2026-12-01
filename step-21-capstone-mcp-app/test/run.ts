// Step 17: `npm test` runs Vitest through this file.
//
// Why: a green run used to print about 13 "uncaught exception" lines from the
// Workers runtime itself. Each one is a test doing something on purpose (the
// list below). With that noise on every run, a NEW uncaught error would look
// like more of the same and nobody would read it. So:
//   - the expected lines are hidden and counted (one summary line at the end);
//   - any OTHER uncaught exception fails the run, even if every test passed.
//
// The runtime writes these lines itself (the Cloudflare Vitest plugin prints
// workerd's logs directly), so Vitest's own log filter can't reach them; we
// filter the output instead. `npm run test:raw` shows everything unfiltered.
import { spawn } from "node:child_process";

// Each expected line, and the test that causes it on purpose.
const EXPECTED: { match: string; why: string }[] = [
  // Step 21: every entry here came from the sales assistant's Workflows and
  // Tasks tests, which are gone. A test that causes a runtime line on
  // purpose adds it back here, with the test that causes it.
];

// Lines that continue the previous one (a stack trace).
const CONTINUATION = /^(stack:|\s+at |\s*\^)/;
const UNCAUGHT = /uncaught exception/i;

const counts = new Map<string, number>();
const unexpected: string[] = [];
let skipping = false;

function filter(line: string): string | null {
  const expected = EXPECTED.find((e) => line.includes(e.match));
  if (expected) {
    counts.set(expected.match, (counts.get(expected.match) ?? 0) + 1);
    skipping = true;
    return null;
  }
  if (skipping && CONTINUATION.test(line)) return null;
  skipping = false;
  if (UNCAUGHT.test(line)) unexpected.push(line);
  return line;
}

function pipe(stream: NodeJS.ReadableStream, out: NodeJS.WritableStream) {
  let rest = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      const kept = filter(line);
      if (kept !== null) out.write(kept + "\n");
    }
  });
  stream.on("end", () => {
    if (rest && filter(rest) !== null) out.write(rest + "\n");
  });
}

const child = spawn("npx", ["vitest", "run", ...process.argv.slice(2)], { stdio: ["inherit", "pipe", "pipe"] });
pipe(child.stdout, process.stdout);
pipe(child.stderr, process.stderr);

child.on("close", (code) => {
  const hidden = [...counts.values()].reduce((a, b) => a + b, 0);
  if (hidden) {
    const detail = EXPECTED.filter((e) => counts.has(e.match)).map((e) => `${counts.get(e.match)}x ${e.why}`).join("; ");
    console.log(`Hid ${hidden} expected runtime lines (${detail}). See test/run.ts, or run npm run test:raw.`);
  }
  if (unexpected.length) {
    console.error(`\nFAILED: ${unexpected.length} unexpected uncaught exception(s), even though the tests may have passed:`);
    for (const line of unexpected) console.error(`  ${line}`);
    console.error("Fix the cause, or if it is expected, add it to EXPECTED in test/run.ts with the test that causes it.");
    process.exit(1);
  }
  process.exit(code ?? 1);
});
