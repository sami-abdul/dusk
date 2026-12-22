## 1. Tests first

- [ ] 1.1 Probe cases A to F as failing tests: source deleted, run rolled back, discard reply, replacement mid-read, old thread retried, revision of an archived draft, failed exclusion lookup, failed reads, removed question
- [ ] 1.2 Tests that a good draft still sends in an old thread and in a busy one

## 2. Fixes

- [ ] 2.1 A check by ID right before each draft confirm and revision, and refusal of a revision for a draft that is not pending
- [ ] 2.2 A check by ID right before each due alert for this device's T3 cards
