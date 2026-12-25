## Why

The question that goes to the plan promises more ties between owners than `answer.ts` accepts: it adds up weak ties across several things in another entry, and it treats an entry over two owners or one changed by the person as a single side. It also cuts each entry's `tied` list to five before removing IDs that did not fit in the question, which can drop real ties. Finally, when a repository lives on a host whose sign-in name is unknown, its account goes out as a number in repository names but can still go out in plain text as a group name.

## What Changes

- Share `sidesOf` between `question.ts` and `answer.ts`, and read a row changed by the person through `was` when computing `tied`.
- Name an entry or a single thing under `tied` only when at least one pair of sides is of two owners and every such pair passes `areShared`. Evaluate single things as their own side with their row's threads as `by`.
- Cut each entry's `tied` list to five after dropping IDs that were not sent in the question, while keeping the question within its character ceiling.
- Omit the name of a found group in the question when it matches an account that goes out as a number.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: `tied` entries match what an answer accepts, and accounts at unknown hosts stay out of group names

## Impact

- `server/src/workstreams/found/question.ts`
- `server/src/workstreams/found/answer.ts`
- `server/src/workstreams/found/plan.ts`
