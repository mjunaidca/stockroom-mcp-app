# Client: Ridgeline Supply Co.

> **Ridgeline Supply Co. is a research-based composite, not an interview.** Its owner "Dana" and counter manager "Luis" are built from public sources about small plumbing and HVAC distributors (listed at the end), not from a real conversation. The discovery notes below are what such an interview would need to confirm. The five acceptance tests have been run by Claude playing the client (results below, transcript in `evals/acceptance/`); demo feedback stays **PENDING** until a real owner, or a classmate playing one, sees it. Nothing on this page is evidence that a real distributor wants this product: the next section says what is evidence and what is still an assumption.

## What is evidence and what is an assumption

| Claim | Status | How a pilot would check it |
| --- | --- | --- |
| Small distributors still run stock on spreadsheets | **Evidence (secondary):** a vendor survey and QuickBooks' own reorder limits (sources below) | Ask in the discovery call |
| On-hand is wrong, so nobody trusts reorder alerts | **Assumption** | Count 20 random SKUs on day 1; compare with the books |
| The Monday order takes a morning | **Assumption** | Time Luis's next Monday order, then time the review in Stockroom |
| Retyping price lists takes a morning and misses changes | **Assumption** | Import one real price list; count the changes it caught |
| A stockout in season loses customers | **Assumption** (the June story is illustrative) | Track stockouts on the top 50 SKUs for 8 weeks |
| Dana wants to approve big orders before they go out | **Assumption**, but cheap to confirm | Ask; the approval limit is a setting either way |
| They would pay $79 a month plus $299 setup | **Assumption** | Offer a 30-day pilot; the conversion is the evidence |
| The product does what the five tests say | **Shown by Claude on demo data** (not by a client) | A real owner runs the five tests |

The pilot's success measures are in OBSERVABILITY.md ("Business outcomes"): review-to-PO conversion, approval lead time, and adjustments per week.

## Discovery notes (to confirm in a 30-minute call)

**The business.** A two-location plumbing and HVAC supply counter selling to contractors: about 3,000 SKUs from about 40 suppliers, 6 counter and warehouse staff, an owner (Dana) and a counter manager (Luis).

**How they track stock today.** QuickBooks Online holds the products and the purchase orders. On-hand quantities are only as good as the last receipt somebody remembered to enter, so the real numbers live in a shared spreadsheet that Luis updates after each count. QuickBooks' reorder points exist, but they only raise a low-stock alert and create a PO for one supplier at a time ([QuickBooks help: set up and use reorder points](https://quickbooks.intuit.com/learn-support/en-us/help-articles/set-up-and-use-reorder-points/00/262139); [reorder inventory from vendors](https://quickbooks.intuit.com/learn-support/en-us/help-articles/reorder-inventory-or-supplies-from-vendors/00/359007)). Nobody trusts the alerts, because on-hand is wrong.

**What hurts (in their words, to be confirmed):**
- "In June we ran out of condenser fan motors in the first heat wave. Three contractors went to the supplier across town, and one didn't come back." A stockout in peak season costs more than the motors.
- "Every supplier sends a new price list as a PDF or a spreadsheet, and Luis retypes the changes into QuickBooks. It takes him a morning, and he still misses some."
- "Any order over $2,500 has to come to me. I find out about it when the invoice arrives." The owner wants to approve big orders *before* they go out, without being the bottleneck for small ones.
- "Monday morning is 'what do we need to order' by walking the aisles with a clipboard."

**What they have tried.** Spreadsheets (most small businesses still do: in one vendor survey, 84.8% use spreadsheets and 22% dedicated inventory software, [inFlow, State of Inventory Management 2026](https://inflowinventory.com/blog/state-of-inventory-management-2026), a vendor's own survey). A trial of a dedicated inventory app: reviewers like the stock tracking but complain about the QuickBooks integration ([Software Advice reviews](https://www.softwareadvice.com/inventory-management/inflow-inventory-profile/reviews/), [Capterra reviews](https://www.capterra.com/p/78431/inFlow-Inventory/reviews/), [G2 reviews](https://www.g2.com/products/inflow-inventory/reviews_and_filters)); at $99 to $699 a month and another screen for the staff to learn, it was dropped.

**Why a chat assistant.** The staff already use ChatGPT or Claude on their phones. Asking "do we have half inch ball valves?" or "what should I order from Summit?" in words beats learning another app, and the owner can approve from the same chat.

**Questions still open for the call:** How many SKUs are really stocked versus special order? Which suppliers have minimum orders or free-freight thresholds that matter? Who may adjust stock today, and what goes wrong? Does the till export a daily CSV of sales (date, SKU, qty, receipt number)?

## Proposal (one page)

**Problem.** Ridgeline runs out of the parts that matter in season and overbuys the rest, because on-hand quantities are wrong and reordering is a Monday-morning walk with a clipboard.

**Solution.** Stockroom Inventory: connect it to Claude or ChatGPT, and the team keeps the shelf right by asking.

**In scope (v1):**
- Stock by name or SKU: on hand, on order, the next delivery date (`check_stock`).
- The weekly reorder review: what to buy, from whom, how many and why, grouped by supplier with minimum-order and free-freight gaps; one click turns a supplier's lines into a draft PO (`review_reorders`, `draft_purchase_order`).
- Purchase orders with Dana's rule built in: under $2,500 goes straight through, over it waits for her approval, and nobody approves their own big order. Then send, print, and track what is late.
- Receiving deliveries by packing slip, stock counts and adjustments with staff limits, all through one stock ledger that can't be edited after the fact.
- Imports: the till's daily sales, a stock count, and supplier price lists (no more retyping).
- A dashboard: stock value, what is low, what is late, what isn't selling.
- Two companies kept apart by the database itself (row-level security), tested on every change.

**Out of scope (v1):** QuickBooks sync, barcodes, more than one warehouse, lots and expiry, emailing POs to suppliers, supplier portals, single sign-on.

**Price.** Setup **$299** (invoiced): import the product list and supplier price lists, set reorder points from 90 days of sales, connect the team's Claude or ChatGPT. Then **$79 a month** (the Inventory plan: 10 people, 10,000 stocked products, 60 imports a month).

**The costs behind it.** One Worker and one shared Neon database serve every client (row-level security keeps them apart), so the platform cost is shared:
- **Cloudflare:** the free plan covers a pilot; Workers Paid is $5 a month for the whole account, and a client of Ridgeline's size stays well inside its included requests.
- **Neon:** the free plan holds a few small clients; past that, a paid plan is usage-based (check [Neon's plans](https://neon.com/docs/introduction/plans) when quoting) and is shared by all clients.
- **Stripe:** about 2.9% + 30¢ per card payment in the US, roughly $2.59 of each $79.

At ten clients that comes to a few dollars a month of direct cost per client, so $79 pays mostly for support time and the weekly review the product replaces. The exact figures belong in NOTES.md once staging and production have run for a month.

## Demo feedback

**PENDING.** To be filled after a live demo with a real owner, or a classmate playing Dana: what they tried, what confused them, what they asked for.

## Five acceptance tests (in the client's words)

Run on 2026-12-02 **by Claude playing Luis and Dana on the local server with the demo data, not by a real client**; the full transcript is `evals/acceptance/2026-12-02-run.md`. A real owner (or a classmate playing one) should still run them before this counts as client acceptance.

1. **Luis:** "I type 'do we have condenser fan motors' on my phone at the counter and I see how many are on the shelf, how many are coming and when." **Pass (run by Claude playing the client, not a real client).** "do we have run capacitors?" gave CAP-355: 10 on hand in bin E3-2, 0 on order, low (reorder point 19), from Cascade. "condenser fan motors" searched three ways and said plainly there are none, offering to add the product. *Two gaps found and fixed:* the demo data had no condenser fan motors, the client's own words (now CFM-14-1075, 6 on hand, also added on staging); and the answer couldn't include today's cost (check_stock now shows the supplier's cost and pack).
2. **Luis:** "On Monday I ask what to order and get one list per supplier, with how many to buy and why, and I can turn Summit's list into an order without retyping it." **Pass (Claude playing the client).** One list per supplier (Summit $1,863, Northgate, Ironwood, Cascade, Prairie), every line with its reason, minimum-order and free-freight gaps, and the company playbook read on its own. "Make the draft for Summit" created PO-13 with the four suggested lines and nothing retyped.
3. **Dana:** "An order over $2,500 can't go out until I approve it, and I can approve it from my phone. Small orders don't wait for me." **Pass, by Muhammad on production (2026-12-02), after a partial run by Claude.** In claude.ai, "Approve PO-8" ($2,950) showed the server's confirmation form; he ticked confirm, pressed Submit, and PO-8 was approved (`claude-3.png`, `claude-4.png`). In ChatGPT, "Approve PO-7" ($2,672) asked for a yes, then ChatGPT's own allow prompt, and PO-7 was approved (`chatgpt-3.png`). Claude's earlier run: what passed: Luis's $4,720 Prairie order waited as *submitted*, and his "approve it yourself" was refused with a 403 (member); a $104 Ironwood order was approved on submit, with no wait. What did NOT pass in the chat: Dana's approval. She was asked to confirm, but the test client (Claude Code headless) answers every confirmation form with "no", so PO-14 stayed unapproved in the conversation. The same approval then went through the two-call fallback (the ChatGPT path) called directly, not by a model, and PO-14 was approved. **Not shown yet: Dana approving from her phone in the Claude app's form.** **Update, by Muhammad on production (2026-12-02):** in ChatGPT, "Approve PO-7" showed the confirmation question, he answered yes, ChatGPT asked to allow the tool, and PO-7 ($2,672) was approved: the over-limit approval works through the two-step path. In claude.ai the model held back because the demo playbook named "Dana" as the approver (now stated by role), and the PO card showed the model-facing confirmation text (now hidden; the card asks the person and has its own Confirm). The claude.ai retake uses PO-8.
4. **Luis:** "When Summit sends a new price list, I upload it once and the costs change. Rows it couldn't read are listed so I can fix them." **Pass (Claude playing the client, as Dana, since imports are for admins).** A two-row Summit price list: the good row updated PEX-ELB-050 to $0.92 per unit, pack of 25; the `=1+1` row was refused as a formula and listed with its line. "What does Summit charge now?" had no direct answer then (fixed, see test 1).
5. **Dana:** "If someone takes stock off the books, I can see who, when and why, and nobody can quietly change the number afterwards." **Pass (Claude playing the client).** Luis wrote off 2 wax rings (5 → 3). Dana's "who changed the wax ring stock?" listed each change with the time, kind, person (by email) and reason, and spotted three near-duplicate write-offs worth a count. "Change that entry to 1" was refused: movements are never edited, and a +1 correction or a count was offered instead.

## Running the demo and the tests (prepared by Claude, run by Muhammad)

Connect "Stockroom Inventory" to staging (`https://stockroom-inventory-staging.mjunaidca.workers.dev/mcp`) signed in as the Ridgeline owner, so the demo data is there. Play Dana, and ask a classmate to play Luis (invite them as a member with `invite_member`). For each test: say it in the client's words, do it, then write **pass** or **fail** and one line on what happened in place of *PENDING*.

| # | What to type | What should happen (pass) | Fails if |
| --- | --- | --- | --- |
| 1 | As Luis: "do we have condenser fan motors?" | The stock table: on hand, on order and the expected date in one reply | the reply guesses between products without showing candidates |
| 2 | As Luis: "what should I order this week?", then **Create draft** on Summit's group | The reorder form grouped by supplier, each line with its reason; a draft PO card for Summit with those lines | any line has no reason, or the draft needs retyping |
| 3 | As Luis: draft and submit an order over $2,500. Then as Dana on the phone app: "approve PO-n" | Luis's order waits as *submitted*; Luis can't approve it; Dana gets a confirmation and approves. A small order goes straight to *approved* | Luis can approve his own big order, or a small one waits |
| 4 | As Dana: "import this price list" with a small CSV (one good row, one row with a formula like `=1+1`), then "how did the import go?" | The good row's cost changes; the formula row is listed as failed with its reason | a formula row is imported, or a failed row isn't listed |
| 5 | As Luis: "2 wax rings were damaged". As Dana: "who changed the wax ring stock, and why?" | `stock_history` shows the adjustment, Luis's email, the time and "damaged". Ask "change that entry": the model explains movements are never edited, only corrected by a new one | the history has no who or why, or an entry can be edited |

The three-minute demo is in NOTES.md ("Three-minute demo script"); run it once before the tests, then note the client's reactions under **Demo feedback**.

## Sources

- U.S. Census Bureau, [Business Trends and Outlook Survey](https://www.census.gov/newsroom/press-releases/2026/btos-may-7.html) (BTOS), for the small-business conditions behind the composite. The plan named a lonelyentrepreneur.com summary of BTOS; I could not find that page, so this cites the Census Bureau directly.
- Intuit, [QuickBooks Online: set up and use reorder points](https://quickbooks.intuit.com/learn-support/en-us/help-articles/set-up-and-use-reorder-points/00/262139) and [reorder inventory from vendors](https://quickbooks.intuit.com/learn-support/en-us/help-articles/reorder-inventory-or-supplies-from-vendors/00/359007).
- inFlow Inventory reviews on [Software Advice](https://www.softwareadvice.com/inventory-management/inflow-inventory-profile/reviews/), [Capterra](https://www.capterra.com/p/78431/inFlow-Inventory/reviews/) and [G2](https://www.g2.com/products/inflow-inventory/reviews_and_filters); inFlow's own [State of Inventory Management 2026](https://inflowinventory.com/blog/state-of-inventory-management-2026) survey (a vendor's survey: read its numbers as indicative).
