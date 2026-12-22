## 1. Tests first

- [x] 1.1 Probe cases A to F as failing tests: source deleted, run rolled back, discard reply, replacement mid-read, old thread retried, revision of an archived draft, failed exclusion lookup, failed reads, removed question
- [x] 1.2 Tests that a good draft still sends in an old thread and in a busy one

## 2. Fixes

- [x] 2.1 A check by ID right before each draft confirm and revision, and refusal of a revision for a draft that is not pending
- [x] 2.2 A check by ID right before each due alert for this device's T3 cards

## 3. Follow-ups

- [x] 3.1 A draft edited in place in T3 is refused: the source must still hold it word for word
- [x] 3.2 A failed lookup by ID of a removed request is tried again on the next tick, with no database change

## 4. Second review

- [x] 4.1 IDs are quoted and looked up, never judged by shape or length; the fingerprint's watched lists stay under the reader's argument limit; fixtures use real ID shapes
- [x] 4.2 The inbox's own confirm and revision messages never retire another draft
- [x] 4.3 Later rows are read on in pages; many rows are not proof of staleness
- [x] 4.4 A rolled-back run's messages count as gone, for the source and for later rows
- [x] 4.5 A word of stopping or changing in a later message retires a draft
- [x] 4.6 A later draft that says it is a revised or new version replaces the earlier one
- [x] 4.7 A failed request lookup is retried once, then waits for the normal schedule
- [x] 4.8 The older full read before a Comms send is removed; the check by ID replaces it
