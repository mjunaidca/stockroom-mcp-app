# Step 19 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 asks for a new Worker and Neon branch after step 18 built a release pipeline

- **Status:** open
- **Where:** `step-19-generative-ui-dashboard/README.md`, Build it with Claude Code, instruction 1.
- **Problem:** the copy prompt renames the Worker to `learn-mcp-step-19` and creates a `step-19` Neon branch. Step 18 just taught one production Worker behind staging and an approval gate; a fresh Worker per step skips that pipeline and leaves the learner's real production untouched by the step's work.
- **Evidence:** step 18 README (staging, promotion, CI gate); AGENTS.md "Each step deploys as its own Worker".
- **Proposed fix:** from step 19 on, say "copy step 18, keep the Worker name, and ship through the step 18 pipeline (staging first, production on approval)", or say both options and why.

## 2. Tool findability: claude.ai searches a connector's tools, so a new tool can be listed but never chosen

- **Status:** open (found live, fixed in this fork)
- **Where:** `step-19-generative-ui-dashboard/README.md`, instruction 5 (evaluate), and step 17's eval.
- **Problem:** a new `show_dashboard` tool passed a 50-case tool-choice eval (Claude Code headless, every tool given to the model) but claude.ai, asked "How did we do last quarter?", kept choosing `get_sales_summary`; it only used the dashboard when the tool was named. claude.ai searches the connector's tools and loads the matches ("Loaded Stockroom STAGING"), and the name had no word the user said. Renaming it `show_sales_dashboard` with a description that opens with the user's words fixed it on the next try.
- **Evidence:** step-19 NOTES.md, "Live debugging" and "Fix" lines; screenshots `claude.png`, `claude-forecast.png`.
- **Proposed fix:** in step 19 (and step 2, tool design), say that a tool's name and the first words of its description are search keys in clients that load tools on demand, and add one live "plain question, no tool named" check per new tool to the evaluation prompt.
