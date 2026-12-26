## Why

The fewer-history-reads change keeps T3 history answers against a fingerprint for up to five minutes. A review showed what the fingerprint misses can reach a send or a push. A draft replaced while its run was still going could be confirmed and sent. A push could go out for a thread renamed to an excluded title of the same length. A question finished and then removed from T3 kept its card open for good. A clock moved backwards kept kept answers alive. A tick after a failed read or a replaced reader read nothing.

## What Changes

- Every path that sends to T3 reads T3 in full, past anything kept, before it decides: a card reply or confirmed draft, a decision, take-default, and a draft confirmed or sent back for revision in Comms. A read that fails sends nothing.
- A push decides on a fresh read. A sync that reused kept answers holds back pushes for this device's T3 cards and starts a fresh read that sends them.
- The fingerprint also covers ask and draft messages in running runs, the exact rows behind every open card and request, title checksums, and projects.
- A request whose row is gone from T3 closes, as a finished one does.
- The age of kept answers uses a clock that never runs backwards.
- A watch tick after a failed read, or with a replaced reader, reads T3 even when the database file did not change.

## Capabilities

### New Capabilities
- `fresh-reads-before-send`: sends and pushes decide on a fresh read of T3 history.

### Modified Capabilities

## Impact

- `server/src/collectors/t3.ts`, `server/src/collectors/t3-runtime-requests.ts`, `server/src/sync.ts`, `server/src/index.ts`, `server/src/services/push.ts`, and tests.
- A send waits for one full read of T3 history first.
