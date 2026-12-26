## Why

GitHub makes the file that people install from out of the whole repository. Of its 1,200 files, about 350 are about how Dusk was made: 61 changes with their plans, the workflows and scripts that run our checks, and instructions for a planning tool. A person who opens the folder, and the agent they work on it with, should find what Dusk does.

## What Changes

- `.gitattributes` keeps those parts out of every archive. What a person needs to run, change and test Dusk stays: the program, its tests, the specs, the pages and `CLAUDE.md`.
- No text in the file leads to something that is not in it. What only the work on this repository needs moves next to the parts it is about.
- An installed copy knows its own files by their time. Until now it compared a hash of all files with the one of the commit, and that fails as soon as one file is left out: every copy would count as changed by its owner.
- A folder that was unpacked and then put into a git repository of the person's own can be installed and updated. Today both stop with an error of git.
- A build leaves the tests out. Building takes about 40 percent less time then, and the server's part half the memory.
- An inbox from an older version opens with every Node 24. Before 24.7 it did not, and only the tests of the file on the oldest Node showed it.
- Three promises of the page `command-inbox` that no longer hold are corrected, because the specs are what a person's agent reads.

## Capabilities

### New Capabilities
- `handed-out-file`: what the file that people get holds, and how a copy made from it knows which of its files a person changed.

### Modified Capabilities
- `command-inbox`: a reply to a paired machine goes over its session, days follow the viewer's own clock, and the quota bars, the switch of many threads at once and the list of due dates are gone.
- `notices`: what is only in the repository, and not in the file, has its notice next to it.
- `real-t3-rig`: the check on a person's computer is called by its path.

## Impact

- `.gitattributes`, `scripts/lib/`, `scripts/build-stamp.mjs`, `package.json`, `CLAUDE.md`, `NOTICES.md`, `docs/development.md`, `.github/workflows/versions.yml`, the build of `server/` and `web/`, and the tests of the commands.
- `pnpm check:mac`, `pnpm check:t3` and `pnpm test:real-t3` go, because `package.json` is in the file. The scripts behind them stay and are called by their path.
- The first update of a copy from before this still says "with changes of your own", because the command that says it is the old one.
