## Why

People who already plan work in another program need a way to share progress and open questions with Dusk without giving it access to their database.

## What Changes

Read one optional JSON file and serve its latest good list to signed-in pages. Report reading problems in Health.

## Capabilities

### New Capabilities

- `flow` reads a plan from a file.

## Impact

The shared contracts, server settings, file adapter, snapshots, API and documentation change. No database change or new dependency.
