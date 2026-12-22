## Why

With a browser open and threads running, the server uses 60 to 90 percent of a core. The fast watch reads T3's history every 2.5 seconds whenever `statev2.sqlite` changes on disk, and T3 writes to it on every event, so every tick starts a full read of about 27 history-reader processes and 5.4 seconds of CPU. The 30-second sync reads everything again.

## What Changes

- One read of a fingerprint covers what can raise or close a T3 ask: active runs, pending requests and queued user messages, assistant messages still running after their run ended, the newest message outside a running run, user messages, and thread archive, settle and title changes.
- The fast watch reads that fingerprint when the file changes, and reads T3 only when the fingerprint changed, its read failed, or five minutes passed since the last full read.
- Reads inside the watch and the 30-second sync are kept against the fingerprint and reused while it holds, for five minutes at most. A read a person asks for, the first read after a start, and a read after the T3 profile changes skip them.
- The turn-items lookup uses bigger batches, so a pass starts fewer reader processes.

## Capabilities

### New Capabilities
- `fewer-history-reads`: T3 history is read again only when something an ask depends on changed.

### Modified Capabilities

## Impact

- `server/src/collectors/t3.ts`, `server/src/adapters/t3-history.ts`, `server/src/sync.ts`, `server/src/index.ts`, and tests.
- No change to the kit's `t3-history`. A host without it reads nothing through it, as before.
