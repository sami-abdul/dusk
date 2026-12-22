## 1. Tests first

- [x] 1.1 Probe cases for alerts as failing tests: failed exclusion lookup, failed reads, removed question
- [x] 1.2 Fixtures with real ID shapes: `%3A` and lengths up to 700 characters

## 2. Fixes

- [x] 2.1 A check by ID right before each due alert for this device's T3 cards
- [x] 2.2 IDs quoted and looked up whatever their shape; watched lists cut at 250 IDs or 58,000 bytes
- [x] 2.3 The draft lookup by ID quotes its ID, so a good draft in an old thread sends on the first try

## 3. Follow-ups

- [x] 3.1 A failed lookup by ID of a removed request is tried again on the next tick, once, then waits for the normal schedule
