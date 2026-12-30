The thread already records who it belongs to. In `server/src/t3-host/asks.ts`, let plain questions follow that rule. Checking who began a run loses questions when the history omits an answer. Keep the separate check for a plan's search.

Exercise the rule in `server/src/__tests__/plain-questions.test.ts` and on two linked T3 servers in `scripts/t3-check/parts/stay.mjs`.

In `server/src/t3-host/aggregator.ts`, check for the person's first words before removing the copies of form answers and approval feedback. A thread the person or T3's command opened has no such limit. Keep the plan search unchanged.

Use the existing first-start markers in `server/src/t3-host/asks.ts`, `server/src/t3-host/routes.ts` and `server/src/t3-host/linked-cards.ts`. Apply the three-day limit and silent arrival only to questions that the earlier rule skipped. A general limit would drop ordinary questions after a long disconnection.
