## Why

A plan can take a project out of a workstream by its own ID and give the rest of that workstream to another one. When the project was all that was open in there, Dusk sent the rest along with it. So a repository in the person's own account followed a client's project into the client's workstream, although the plan had said where the repository belongs. And the project still counted for the workstream that it left, so the second half of the answer was thrown away as a mix of two owners.

## What Changes

- What an entry of an answer takes out of a workstream no longer counts for that workstream when Dusk looks whose it is. When the entry does not get what it names, that counts where it stays.
- What is left of a workstream no longer follows the part that left when it is another owner's, or when it is a repository of the person's own and only a client's project or repository left. It stays with the entry that names the workstream then, or stands where it was.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: how an answer that takes a workstream apart is read

## Impact

- `server/src/workstreams/found/answer.ts`
