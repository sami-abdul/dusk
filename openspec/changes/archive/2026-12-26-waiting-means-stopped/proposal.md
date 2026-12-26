## Why

The tab "Waiting" said 0 while three rows of Workstreams were marked "Waits on …". The tab went by where a workstream stands, the mark by any single thing in it that waits for somebody. So a row that needs the person or goes on well looked as if others held it up. And the tab had workstreams in it that went on: one late task of somebody was enough.

## What Changes

- "Waiting" now means that the work stands still until somebody else does something: nothing waits for the person, no agent is at work, the person has no next step there, and nothing else that was begun goes on.
- "Waits on …" stands on those rows only, with the names of those who hold the work up. The tab and the mark say the same.
- The sentence of such a row says what everything waits for, such as "Everything waits for Theo's review of “Checkout”."
- A task whose pull request waits for somebody else's review waits with it. It is not the person's next step any more.
- What waits for others in a workstream that goes on is in its panel under "You wait for", as before.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: when a workstream waits, whom it names, and what its sentence says.

## Impact

- `server/src/workstreams/found/standing.ts`: the rule and the sentence.
- `web/src/components/workstreams/`: the words of the empty tab, and the faces of the panel. `web/src/lib/workstreams-changes.ts`: whom a merged row names before the server has answered.
