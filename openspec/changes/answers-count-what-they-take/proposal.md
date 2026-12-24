## Why

A plan can take a project out of a workstream by its own ID and give the rest of that workstream to another one. When the project was all that was open in there, Dusk sent the rest along with it. So a repository in the person's own account followed a client's project into the client's workstream, although the plan had said where the repository belongs. And the project still counted for the workstream that it left, so the second half of the answer was thrown away as a mix of two owners, or the person's own work went to the client's group with it.

## What Changes

- What an entry of an answer takes out of a workstream no longer counts for that workstream, neither when Dusk looks whose it is nor when it looks to which group it belongs. When the entry does not get what it names, that counts where it stays.
- What is left of a workstream no longer follows the part that left as a whole. Each place in it goes along for itself: with what works in it, or with what is of its own owner. A repository of the person's own does not follow a client's project. What follows nothing stays with the entry that names the workstream, or stands where it was.
- A workstream that an entry only calls otherwise, by naming its open work and nothing else, stays one.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: how an answer that takes a workstream apart is read

## Impact

- `server/src/workstreams/found/answer.ts`
- `server/src/workstreams/found/question.ts`
