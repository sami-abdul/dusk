## Why

Probes against the previous release and the current one showed six ways a stale draft or alert still goes out, on both versions. A draft whose source message was deleted, whose run was rolled back, or that the user told the agent to discard can still be confirmed. A replacement that lands while the read before a send is out is missed. A replaced draft in a thread outside the scan window is refused once and sent on retry. A revision can be asked for a draft that is no longer pending. An alert goes out when the exclusion check or the thread read fails. A waiting question whose row is gone is still pushed once.

## What Changes

- Right before a draft is confirmed or sent back for revision, one read of T3 by ID checks that the draft's source message is still there and still holds the draft word for word, that no later draft for the same person and channel follows it, and that the user wrote nothing later in that thread. Anything else, including a source that cannot be found or read, refuses the send, and every retry reads again and refuses again.
- A revision is refused for a draft that is no longer pending.
- Right before an alert for this device's T3 card is pushed, one read by ID checks that its thread still exists under an allowed title and, for a request card, that the request row is still active. A failed read or a failed lookup holds the alert. It goes out on the next good read if it is still due.
- A lookup by ID of a removed request that fails is tried again on the next tick, once.
- IDs are quoted and looked up whatever their shape, and the full read before a Comms send is removed, since the check by ID covers it.

## Capabilities

### New Capabilities
- `stale-draft-and-alert-sends`: a check by ID right before each draft send and each alert.

### Modified Capabilities

## Impact

- `server/src/collectors/t3.ts`, `server/src/collectors/t3-runtime-requests.ts`, `server/src/index.ts`, `server/src/sync.ts`, and tests.
- One small read of T3 before each draft send and each due alert.
