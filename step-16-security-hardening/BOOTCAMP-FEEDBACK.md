# Step 16 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 assumes a new Worker and Neon branch per step

- **Status:** worked around in this fork.
- **Where:** `step-16-security-hardening/README.md`, Build it, prompt 1.
- **Problem:** it renames the Worker to `learn-mcp-step-16` and creates a `step-16` Neon branch. A learner who keeps one stable Worker from step 13 (so clients connect once, and the free plan's 10 D1 databases last) must skip both.
- **Proposed fix:** say "if you deploy each step as its own Worker" in the prompt, or offer the stable-Worker path from step 13 on.
