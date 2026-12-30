Carry the existing turn type from the stored ask onto the card in `server/src/t3-host/linked-cards.ts`. In `server/src/collectors/t3.ts`, `server/src/services/card-dedup.ts` and `server/src/asks/outcome.ts`, keep the two groups separate when checking for replacements.

Check for repeats when selecting the questions in `server/src/t3-host/aggregator.ts`. Separate the question from its lead in `server/src/collectors/plain-ask.ts`. Compare their words in `server/src/collectors/same-question.ts`, with examples in `server/src/__tests__/plain-ask.test.ts`. A report can reverse the direction of a change while using all the same words. Keep what Dusk saw before the person answered or closed the card separate from any later request, without comparing clocks across machines.

Check the plan reader in `server/src/asks/reader.test.ts`. Exercise both reading orders and the link alone in `server/src/__tests__/plain-questions.test.ts`.
