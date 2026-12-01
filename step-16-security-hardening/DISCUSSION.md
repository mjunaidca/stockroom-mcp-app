# Step 16 discussion

Muhammad's questions, the decisions and why, in order.

## The problem this step solves (2026-12-01)

Until now we asked "does it work?". This step asks "what happens when someone tries to make it do the wrong thing?". Indus Retail's security team will not connect Stockroom until we can show, for each way it could go wrong, what stops it and a test that proves it.

Three things are new for an MCP server compared to an ordinary web app: the model can be steered by text inside our own data (a customer note that says "now remove all members"), the server acts with a person's authority while that person is not watching each call, and one wrong yes can't be undone.

The step is done when SECURITY.md lists every risk with its fix and a passing test, the destructive tools ask before they act, and the hardened server is deployed and still works in Claude.
