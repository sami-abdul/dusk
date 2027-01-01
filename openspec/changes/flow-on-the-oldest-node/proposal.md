## Why

On Node 24.0.0 the Flow reader cannot find its TypeScript imports in a worker. Tests stop before they reach the list, and the daily startup check never asks the built program to read one.

## What Changes

Start the reader from source with an explicit TypeScript loader in the worker. Ask the built program to read a sample list during the daily version check.

## Capabilities

### Modified Capabilities

- `tests-on-github` checks Flow from source and after the build on every version.

## Impact

- `server/src/adapters/flow.ts` and `server/src/flow/` start the source reader.
- `server/src/__tests__/flow-threads.test.ts` dates a new question after the first list, even if setup crosses a minute boundary.
- `scripts/ci/run-part.mjs` checks the built program.
