## 1. Tests first

- [x] 1.1 Probe cases A to F as failing tests: source deleted, run rolled back, discard reply, replacement mid-read, old thread retried, revision of an archived draft, failed exclusion lookup, failed reads, removed question
- [x] 1.2 Tests that a good draft still sends in an old thread and in a busy one

## 2. Fixes

- [x] 2.1 A check by ID right before each draft confirm and revision, and refusal of a revision for a draft that is not pending
- [x] 2.2 A check by ID right before each due alert for this device's T3 cards

## 3. Follow-ups

- [x] 3.1 A draft edited in place in T3 is refused: the source must still hold it word for word
- [x] 3.2 A failed lookup by ID of a removed request is tried again on the next tick, with no database change
