## Why

T3 message and request IDs contain `%` and run to several hundred characters. The fingerprint, the draft lookup and the alert path judged IDs by a short pattern, so they watched none of these rows, answered 503 for a good draft in an old thread on its first try, and could not check an alert by ID. Probes also showed an alert going out when the exclusion check or the thread read failed, and a waiting question whose row was gone being pushed once.

## What Changes

- IDs are quoted and looked up whatever their shape or length. Only an ID the reader cannot be handed, empty or with a NUL, is unreadable. Each watched list in the fingerprint keeps at most 250 IDs and 58,000 bytes, so the query stays under the reader's argument limit.
- Right before an alert for this device's T3 card is pushed, one read by ID checks that its thread still exists under an allowed title and, for a request card, that the request row is still active. A failed read or a failed lookup holds the alert. It goes out on the next good read if it is still due.
- A lookup by ID of a removed request that fails, or misses a row once, is tried again on the next tick, once.
- The draft send path stays as it is, with its ID lookup quoted. The check of a draft right before its send, and the question about later activity, are the separate change `draft-later-activity-question`.

## Capabilities

### New Capabilities
- `stale-draft-and-alert-sends`: IDs looked up whatever their shape, a check by ID right before each alert, and a bounded retry of a failed request lookup.

### Modified Capabilities

## Impact

- `server/src/collectors/t3.ts`, `server/src/collectors/t3-runtime-requests.ts`, `server/src/sync.ts`, and tests.
- One small read of T3 before each due alert.
