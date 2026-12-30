In `server/src/t3-host/asks.ts`, use the same search separately for ordinary questions and those from turns that another agent began. Save the distinction in optional ask content. A missing field means an ordinary question. Apply the date limits during selection so an excluded question can never close an existing one. Check the same rule when sending an answer.

In `server/src/t3-host/aggregator.ts`, count the person's first words before removing the copies of form answers and approval feedback. Use that limit only for the additional question. A thread the person or T3's command opened has no such limit. Show this card alongside the others as for a point found by a reading. Keep the plan search unchanged.

Use the existing first-start markers in `server/src/t3-host/asks.ts`, `server/src/t3-host/routes.ts` and `server/src/t3-host/linked-cards.ts`. Apply the three-day limit and silent arrival only to the additional questions.

Exercise the rule in `server/src/__tests__/plain-questions.test.ts` and on two linked T3 servers in `scripts/t3-check/parts/stay.mjs`. Let `scripts/t3-check/lib/scene.mjs` check the number of cards for a thread throughout the trial.

Look up the kinds of stored questions on the thread, including answered and replaced ones. When T3 omits who began an unfamiliar turn, protect an unanswered ordinary question. Give the additional card the existing flag that lets older versions show a question alongside others. Keep the history size and T3 requests unchanged.
