# Step 19 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 asks for a new Worker and Neon branch after step 18 built a release pipeline

- **Status:** open
- **Where:** `step-19-generative-ui-dashboard/README.md`, Build it with Claude Code, instruction 1.
- **Problem:** the copy prompt renames the Worker to `learn-mcp-step-19` and creates a `step-19` Neon branch. Step 18 just taught one production Worker behind staging and an approval gate; a fresh Worker per step skips that pipeline and leaves the learner's real production untouched by the step's work.
- **Evidence:** step 18 README (staging, promotion, CI gate); AGENTS.md "Each step deploys as its own Worker".
- **Proposed fix:** from step 19 on, say "copy step 18, keep the Worker name, and ship through the step 18 pipeline (staging first, production on approval)", or say both options and why.
