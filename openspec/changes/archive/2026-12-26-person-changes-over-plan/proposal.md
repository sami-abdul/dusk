## Why

What the person changes in their list has to win over what a plan says, and they have to be able to take it back. The two were mixed: a look laid the person's changes over what the rules found, then the plan's last answer over that, and then the changes once more. So where the plan had made two workstreams of one, or one of two, a change of one of them could rename, move or swallow another one, and a pin could take its repository away. What they took back after a later answer of the plan could leave something behind.

## What Changes

- A look lays the plan's last answer over what the rules found, and what the person changed goes over that once.
- What is kept of an answer has nothing in it that the person said. So each of their changes can be taken back, also after another answer.
- The plan is still asked about the list as the person has it, with all that they changed.
- A workstream that the person changed is the one that has most of it, whatever a look or a plan makes of the rest. It keeps its ID, its name and its place.
- A group that the person made is one group, also when they gave it another name and began threads with that.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: how the person's changes lie over what a plan said

## Impact

- `server/src/workstreams/found/last.ts` lays the last answer over the rules' rows alone, and `plan.ts` takes out of a new answer what only the person's word did
- `server/src/workstreams/found/kept.ts` and `lay.ts` find the workstream that a row is, and `said.ts` the group
- The page and the calls are as they were
