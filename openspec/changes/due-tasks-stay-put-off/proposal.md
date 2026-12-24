## Why

Due tasks of Linear and Plane share one card for each day. Someone who snoozed that card until Monday had the same tasks back a minute after midnight, on the card of the next day. So Snooze held for hours and never for days, whatever time was picked.

## What Changes

- Due tasks that a person put off stay on the card they were put off with until its time comes, over all the days between. No card of those days shows them.
- Tasks that become due meanwhile come as always.
- When the time comes, the tasks that are still due join the card of that day, so there is one card and not two.
- A task that is done or due later by then leaves the card. When none is left, the card closes by itself.
- A task that the person moves to today counts for today, also when it was put off.
- A snoozed card gets no new tasks. They stand on another card of that day, where the person sees them.
- Done on a card that was put off holds for the rest of that day, as Done does on every card of due tasks.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: a snoozed card of due tasks holds until its time.

## Impact

- `server/src/linked-accounts/account-reads.ts`, `server/src/db.ts`, `server/src/sync.ts`, `server/src/index.ts` and their tests.
