## Why

Due tasks of Linear and Plane share one card for each day. Someone who snoozed that card until Monday had the same tasks back a minute after midnight, on the card of the next day. So Snooze held for hours and never for days, whatever time was picked.

## What Changes

- Due tasks that a person put off stay on the card they were put off with until its time comes, over all the days between. No card of those days shows them.
- Tasks that become due meanwhile come as always.
- When the time comes, the tasks that are still due join the card of that day, so there is one card and not two.
- A task that is done or due later by then leaves the card. When none is left, the card closes by itself.
- A task that the person moves to today counts for today, also when it was put off.
- A card that the person put away gets no new tasks, whether they snoozed it, closed it or hid it. What becomes due stands on another card of that day, where the person sees it. Until now it opened the closed card again, with everything on it.
- Done and Hide hold for the rest of that day, also on a card that was put off before.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: a snoozed card of due tasks holds until its time, and a closed one until the next day.

## Impact

- `server/src/linked-accounts/account-reads.ts`, `server/src/db.ts`, `server/src/sync.ts`, `server/src/index.ts` and their tests.
