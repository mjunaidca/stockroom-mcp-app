# Step 18 defence cues

Cues, not a script. Up to five minutes, in your own words (SUBMITTING.md section 10): it works, one tool end to end, one tenant-isolation decision, one change you made. Glance at a cue, then talk.

## 1. It works (about 1 minute)

- Show the GitHub run with four green boxes: test → staging → eval → production (`pipeline-first-release.png`, or the live Actions page).
- Two URLs: production `stockroom-mcp…/mcp`, staging `stockroom-mcp-staging…/mcp`. Two connectors in Claude.
- Ask staging in Claude: "Which company am I connected to, and who is our best customer?" → Alpha, its marker on top.
- One sentence: what would have happened to a customer last week if a change broke `create_order`?

## 2. One tool end to end (about 1.5 minutes)

Pick `get_sales_summary` (the one in your screenshots). Follow it through the release, not just the request:
- The request: token → company from the token → membership re-checked in D1 → tier → Hyperdrive → Neon under row-level security → widget.
- The release: the commit → tests (including the cross-tenant suite) → its wording fingerprint (was it measured?) → staging → your Approve → production.
- Ask yourself out loud: which of those gates would catch a reworded description? Which would catch a wrong Hyperdrive id?

## 3. One tenant-isolation decision (about 1 minute)

Choose one:
- **Staging shares nothing with production**: own D1, KV, queues, Workflow name, Neon project, secrets. Why the Workflow needed a new name but the Durable Object didn't (the locker "A1" vs the company name in the city).
- **The marker customers**: why identical demo data could not prove Indus reads its own database, and what the marker proved.
- **No customer row in staging**: why a full copy of production was the wrong default (and why it would not even have lined up).

## 4. One change you made (about 1 minute)

Choose one, and say the trade-off:
- **One trunk with an Approve button**, not a staging branch. What decides it: is what reaches production exactly what staging ran?
- **`npm run deploy` goes to staging.** Safe default, dangerous action named.
- **The eval moved from CI to an evidence gate** when the token would not work. What you kept (the rule) and what you gave up (Codex #2: a hand-edited report would pass).
- **Retiring steps 04 to 12** to make room for staging's D1: why export first.

## Be ready for

- "The first release skipped your approval." What GitHub's banner said, why (admin bypass), what you changed (`can_admins_bypass: false`).
- "How fast is a rollback, and what can't it undo?" 8 seconds; data a bad version already wrote.
- "Why not one token per environment?" Cloudflare tokens are account-wide; the real separation is the GitHub environment (and next, a separate Cloudflare account).
- "What's not done?" Alerting, the CI eval token, the speed fix (NOTES backlog).

After recording: add the link to NOTES.md.
