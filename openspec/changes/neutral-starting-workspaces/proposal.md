## Why

A new install starts with three workspaces named Primary Client, Agency & Products and Personal. Those names describe one operator's business, not a newcomer's. HQ's default for new installs is two neutral workspaces, Work and Personal, which the operator can still rename in `workspaces.json`.

An inbox without `workspaces.json` reads the built-in defaults at every start, so swapping them would rename every existing inbox and move its cards, history and sorting under new IDs.

## What Changes

- A new install starts with Work and Personal. Work takes what no pattern names, and both tracker sources.
- The first start of this version on an existing database records that the inbox keeps the original three workspaces, with the same IDs, names, order and sorting rules. That holds whether the owner changed anything or not, and for an inbox in the middle of setup. A brand new database records Work and Personal. The record is read at every later start.
- `workspaces.json` still replaces the defaults entirely, as before.
- Where a thread, conversation or host alert goes when no pattern names it is one helper. A workspace may be marked as that fallback; without a mark, the second workspace is used as before.
- The README names the new defaults and says older inboxes keep theirs.

## Capabilities

### New Capabilities
- `starting-workspaces`: the workspaces a new install starts with, and the rule that an existing inbox keeps its own.

### Modified Capabilities

## Impact

- `server/src/config.ts` holds both default sets in one place, and the fallback helper.
- `server/src/index.ts` applies the recorded set right after the database opens.
- `server/src/db.ts` tells an existing database from a new one and gives a new one the mark before its migrations run.
- `packages/shared/src/types.ts` and `packages/shared/src/schemas.ts` add the optional `fallback` mark.
- One-line changes where the fallback was written out: `server/src/sync.ts`, `server/src/collectors/health.ts`, `server/src/services/automation.ts`, `server/src/linked-accounts/feed.ts`.
- `README.md`, and `.gitignore`, which lets the fixture databases in.
- Tests: `server/src/__tests__/starting-workspaces.test.ts`, with databases made by earlier builds and the script that made them in `server/src/__tests__/fixtures/inbox-databases/`, `server/src/__tests__/shared-contracts.test.ts`, whose snapshot check leaves the new routing mark out as it does the patterns, and tests that named the old defaults.
