## Context

Review of the fewer-history-reads change found five faults, two of them able to send or push on stale data. Active-run messages change on about a third of watch ticks while threads run, so putting all of them in the fingerprint would mean a full read on a third of ticks.

## Decisions

- **Sends read fresh.** Reply, decide and take-default already read the ask's thread in T3 by ID before they send, past anything kept, and refuse with 409 when it changed or 503 when it cannot be read. Comms confirm and revise of a T3 draft had no such read: they now run a forced watch read with nothing kept before they look at the stored draft whenever the inbox may lag T3, that is when a tick skipped on the fingerprint or a sync reused kept answers since the last full read, the database changed since, or a pass is running. Otherwise the last read was a full read of T3 as it is now. They refuse with 409 when the draft changed or closed in that read, and with 503 when the read failed. Without the history reader nothing is kept, so they skip it. Rejected: trusting the fingerprint for sends, because it cannot see every column by design.
- **Pushes read fresh.** A full sync that reused kept answers holds back pushes for cards from this device's T3 that would go out now, and starts a forced watch read that pushes them. Paired machines' asks, read from their own stream, and cards without a thread push as before. Rejected: a fresh full sync per push, because the watch read covers every T3 card.
- **Ask and draft messages in running runs.** The fingerprint lists assistant messages in active runs whose text holds a draft, `NEEDS YOU`, `FAILED`, `DONE` or a scoped reply marker, matched case-sensitively, with the state of the item that publishes each. Rejected: every active-run message, because those change on about a third of ticks.
- **Watched rows.** The fingerprint reads, by key, the request row and ask message behind every open, snoozed or hidden card and the source message of every draft waiting for review, the newest 250 of each. A row that changes in time or size, or is removed, changes the fingerprint. Rows past 250 wait for the five-minute read. Rejected: counting overflow as a change, because a large inbox would then read everything on every tick.
- **Title checksums.** The thread part adds sums of each title's first, last and middle characters and its length, weighted by characters of the thread ID, so a rename to a title of the same length shows. Rejected: a checksum of every character, which cost about 0.8 s a read on a live install.
- **A removed request closes.** A by-ID read that succeeds and does not return a request row closes its card as removed. An older test that kept such a card open now expects it closed.
- **Monotonic age.** Kept answers age by `performance.now()`, and a negative age counts as expired.
- **Owed reads.** After a failed read, or when the reader or database file is another file, the watch reads T3 on its next tick even when the database file did not change.

## What may still be up to five minutes late

See the PR for the table of columns. In short: Workstreams metadata (subagents, run and thread times, queue positions), projects, edits to old messages that back no open card or draft, a rename that keeps every checksummed character of a thread, and a run moving from one ended state to another. None of them can send a message or a push on its own, since both read fresh first.
