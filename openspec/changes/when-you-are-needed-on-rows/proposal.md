## Why

Workstreams says that a workstream needs you, and not when. A question that has time until Tuesday looks as urgent as an agent that stands still now, and a task of yours that is due on Friday shows up on Friday. To know when you are needed next, you have to open every one of them.

## What Changes

- **When and for what.** Each workstream says when you are needed there next, for what, and what opens it. It takes the first of what its agents ask, of your own tasks with a day, and of the reviews that wait for you.
- **Needed today, or later.** A workstream needs you when that is overdue, for today, or when something stands still until you act. Otherwise it is done, moving, waiting or quiet, with the day beside it.
- **What holds nobody up** has no date: a review without one, an offer of an agent, a run that goes on by itself.
- **What you put off** counts from the time that you gave it.
- **The order.** Within a group, of those that stand alike, the one that needs you first comes first.
- **A new day** changes all this by itself, at midnight of your clock.

The days, their names and their order are those of Needs you, from the same rules.

## Capabilities

### New Capabilities
- `next-needed`: when the person is needed next in a workstream and for what, and how that decides where it stands.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/found-workstreams.ts` with its schema: `nextNeeded` and `apart` of a workstream, `nextNeeded` of a group. `packages/shared/src/when-needed.ts` says which question of a card comes first.
- `server/src/workstreams/found/`: when the person is needed, the standing, the order, and midnight.
- `server/src/t3-host/aggregator.ts`: the questions that the person put off.
- `web/src/components/workstreams/`: the day on each row, the tab "Needs you" by day, and one line on top of the page.
