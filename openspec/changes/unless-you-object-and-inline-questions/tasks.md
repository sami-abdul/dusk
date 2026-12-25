## 1. Shared policy and relative deadlines
- [x] 1.1 Update `isPlainQuestion` in `packages/shared/src/decision-policy.ts` so first-person future agent statements (`I will ...`, `Unless ..., I will ...`) do not offer `"Done"`
- [x] 1.2 Add relative forward duration parsing (`within`/`in` minutes, hours, days) anchored to `anchorIso` in `server/src/collectors/deadlines.ts` with `YYYY-MM-DD HH:mm` / `YYYY-MM-DD` labels

## 2. Plain-word ask rules and multi-question items
- [x] 2.1 Add unless-you-object default-action detection in `server/src/collectors/plain-ask.ts` (whole sentence as `defaultAction`, rest of paragraph as `context`), and narrow `WAITS` so `"I won't touch it unless you ask."` stays a non-ask
- [x] 2.2 Collect all consecutive inline questions in one paragraph (numbered and unnumbered, including those preceded by a `needs` colon lead-in) and expose structured `items` on `PlainAsk`
- [x] 2.3 Wire `PlainAsk.items` and message `finishedAt` through `plainLines`, `readPlainQuestion`, `t3-host/linked-cards.ts`, `t3-host/passing-asks.ts`, `collectors/t3.ts`, and `asks/compare.ts`

## 3. Tests and verification
- [x] 3.1 Add failing-without-fix unit tests for every brief example and variant across `plain-ask.test.ts`, `deadline-reading.test.ts`, `closing-card.test.ts`, `plain-questions.test.ts`, and `default-note.test.ts`
- [x] 3.2 Measure against the 184 plain endings (>= 63 asks, <= 9 offers, 0 reports) without copying any audit text into the repository
- [x] 3.3 Run shared/server/web typechecks, targeted tests, `openspec validate --strict`, self-review, and GitHub CI
