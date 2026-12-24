## Why

Somebody who never saw Dusk before installed it on a computer without pnpm, used it and removed it again. Two folders stayed behind.

- The removal named the folder in which pnpm keeps packages, and said "which your own projects share if you use pnpm". This person did not know what pnpm is. They could not tell how big that folder is, or whether they may delete it. It held 223 MB.
- It did not name the second one, `~/.npm` with 36 MB. There npm keeps the pnpm that it fetched for the build.

## What Changes

- When nothing else on the computer uses the packages, the last lines of the removal say so, with the size of both folders together and one command that deletes them.
- When other projects use them too, it names one of those projects and gives no such command.
- When Dusk cannot know, it says that.
- A person with a pnpm of their own gets the command with which pnpm deletes what no project uses.
- The speech model of dictation is named with its size.

The removal still deletes neither folder itself, because they are not in Dusk's folder.

## Capabilities

### New Capabilities

### Modified Capabilities
- `update-command`: the removal says how big the packages are that it leaves, who else uses them, and how they go away.

## Impact

- `scripts/lib/packages.mjs` (new), `scripts/lib/remove.mjs`, `scripts/lib/make.mjs`, and one word in `scripts/lib/install.mjs`.
- `scripts/lib/copies.mjs`: the size of a folder does not count what links in it lead to.
- `docs/running.md`.
- `server/src/__tests__/move-and-remove.test.ts`, `server/src/__tests__/update-command.test.ts`.
