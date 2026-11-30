# Step 10 defence cues

Up to five minutes. Cues, not a script: say each part in your own words, with the screen showing what you talk about. The rubric asks for four things: it works, one tool end to end, one tenant-isolation decision, one change you made.

## 1. It works (about 45 seconds)

Show: `claude.png` (or Claude live): "Loaded skill monthly-sales-review" and "Loaded skill company-playbook", then the review headline (81.1% of 750,000). Then `chatgpt.png`.

Say, in your words:
- The problem: every user got a different "monthly review", and nothing knew each company's target or sign-off rules.
- A skill is a playbook the model loads only when the job comes up; at connect it costs one line.
- Claude loads our skills. ChatGPT doesn't support skills yet, so it used `get_company_playbook` and the same tools instead, and still got a review.

## 2. One tool end to end: `update_company_playbook` (about 90 seconds)

Show: `src/playbook.ts` (the allowlist and `renderPlaybookSkill`), then `claude-playbook-change.png`.

Walk the path of one sentence an admin types:
- The admin asks Claude to change the target; the tool checks the role from the database on this very request (a member is refused).
- The input passes the allowlist: one line, plain characters, no `#`, quotes, backticks, `@` or links. Why: the person who writes is not the person whose model reads it.
- It is saved in the company's own database, under row-level security.
- On the next request the skill is rebuilt from that row: our rules first, then the admin's lines in quotes under "Company data (quoted)".
- The text changed, so its fingerprint (sha256 digest) changed, so Claude must ask the user to approve again. Point at the screenshot where it said so.

## 3. One tenant-isolation decision: the same skill address for every company (about 60 seconds)

Show: `src/skills.ts` (`skillsFor`), then the "skills" block in `test/tenancy/cross-tenant.test.ts`.

Cover:
- The options: put the company ID in the address, or one address for everyone with the content built from the verified token. You chose one address: there is no company ID anywhere a client could change.
- Every skill answer is marked `cacheScope: "private"`, because one list can hold one company's playbook.
- The proof: both test companies save playbooks with marker words; neither ever sees the other's through list, get or read, even with the SQL filter deleted (row-level security still stops it), and guessed addresses with the other company's ID are refused.

## 4. One change you made (about 60 seconds)

Pick one:
- **The ChatGPT bug** (best story): "We couldn't confirm the connection." What you saw in the logs (sign-in, discover, tool list, then nothing), the guess, the check (`\p{L}` is JavaScript-only; Python's regex refuses it), the fix (enforce in code, publish no pattern) and the test that now stops it coming back.
- **P1**: removing the three questions that `get_sales_summary` already answered: one question, one tool.
- **F1**: copying your accounts and companies so a new step doesn't cost a new sign-up and re-seeding.

## 5. Close (about 15 seconds)

One sentence: tools say what the model can do, skills say how the company does the job, and the server decides who gets which.
