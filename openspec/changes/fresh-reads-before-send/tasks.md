## 1. Tests first

- [x] 1.1 Failing tests for a replaced draft during a run, a same-length rename before a push, a removed request, and a clock moved back
- [x] 1.2 Tests that every send route reads fresh and refuses on a failed read

## 2. Fixes

- [x] 2.1 Fresh read before every send, and before pushes from a sync that reused kept answers
- [x] 2.2 Fingerprint parts for active-run ask and draft messages, watched rows and title checksums
- [x] 2.3 Removed requests close; monotonic age; owed reads after a failure or a replaced reader

## 3. Measure

- [ ] 3.1 CPU with a browser open, with none, and without the kit, on a copy under the same load
