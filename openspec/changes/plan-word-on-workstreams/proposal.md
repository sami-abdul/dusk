## Why

The plan that a person picked reads the conversations of their agents for the Inbox. The same answer says whether a piece of work is finished, what it is and how to look at it. Workstreams does not hear of it. There, only facts decide whether something is finished, so a report without the word `DONE`, or with a remark beside "none", is never shown as finished work, and a mere status can be.

Three changes each had this as their last open task: `plan-reads-the-asks` (6.1), `when-you-are-needed-on-rows` (2.7) and `done-on-workstreams` (2.3). It is one piece of work, so it stands here once. This is a plan. Nothing of it is built.

## What Changes

- What a plan read as finished in a thread of the person's own reaches Workstreams, and wins over the first look by facts.
- When a plan read there that the person is needed at a certain time, the workstream says so, also while no card shows it.
- Without a plan, and until it has read a message, everything stays as it is.

## Capabilities

### New Capabilities

### Modified Capabilities
- `finished-work`: the word of the plan decides before the facts.
- `next-needed`: what a plan read counts as well.

## Impact

- `server/src/asks/`: the kept readings are the source. No new question goes to a plan.
- `server/src/workstreams/finished/`: takes in the word of the plan already, but nobody hands it over.
- `server/src/workstreams/found/`: when the person is needed next.
- `server/src/index.ts`: joins them.
- The check of endings (#342) gives an ask that was missed a card, and such a card counts in Workstreams today. What is left is what no card shows.
