## 1. Tests first

- [x] 1.1 Reader-count tests for the watch, the 30-second sync, fresh reads and the five-minute bound
- [x] 1.2 Tests that a reply, an answered or cancelled request, and a failed or interrupted run each read T3 again

## 2. Fewer reads

- [x] 2.1 Fingerprint read and kept reads in the collector
- [x] 2.2 Fast watch and 30-second sync use them; other syncs read fresh
- [x] 2.3 Bigger turn-items batches

## 3. Measure

- [x] 3.1 Before and after on a copy of the database under the same write load, with a browser open, with none, and without the kit
