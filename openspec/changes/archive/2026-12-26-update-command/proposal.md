## Why

A person who gets Dusk as a public repository or as an unpacked archive has no safe way to update it. The README asks for some twenty steps by hand, a build writes into the folder the running copy reads, and nothing goes back when the new version does not start. Moving, starting over and removing Dusk are not described at all. Known faults such as an old Node.js, a missing build or a port in use end in a stack trace. The licences of the artwork and code Dusk ships are not shown anywhere. And with two T3 profiles on one computer, a tidying plan picked under one replaces the pick of the other.

## What Changes

- One command for each job: `scripts/install.sh`, `scripts/update.sh`, `scripts/move.sh`, `scripts/start-over.sh` and `scripts/remove.sh`, for a git checkout and for an unpacked archive, on macOS and Linux.
- Each version is built in a folder of its own, `.versions/<date>-<commit>`, and one rename switches to it. The running copy never reads a folder a build writes to.
- An update says what it will do, stops when files were changed by hand, tries the new version before it stops the old one, keeps a copy of the inbox and settings, and goes back by itself when the new version does not answer.
- `pnpm start` runs a small parent that names each known fault in one line and starts the server again when it asks for a restart.
- `NOTICES.md` holds the licence texts that the shipped artwork and code ask for, and Settings shows it under "About" with the version that runs.
- The README is rewritten for someone who has never seen Dusk. What only some people need moves to pages under `docs/`.
- `scripts/address.sh` tells Dusk the address at which a phone opens it, so nobody edits a settings file for that.
- Each T3 profile keeps its own tidying plan.

## Capabilities

### New Capabilities
- `update-command`: install, update, move, start over and remove, one command each.
- `notices`: the licences of what Dusk ships, and where a person reads them.
- `newcomer-readme`: what the README holds and how it stays right.
- `tidying-plan-per-profile`: one tidying plan for each T3 profile.

### Modified Capabilities
- `archive-updates`: an archive is updated by the same command, not by steps in the README.
- `portable-setup`, `t3-setup`: building by hand and the login service are described in `docs/running.md`.

## Impact

`scripts/`, `README.md`, `docs/`, `NOTICES.md`, `package.json`, `server/src/start.ts`, the health answer, a new `/api/about`, one section in Settings, and `server/src/services/automation.ts`. An inbox and a login service from before this change keep working. `scripts/keep-running.sh` changes only after the launchd fix from the `whatsapp-steps-and-restart` change is on main.
