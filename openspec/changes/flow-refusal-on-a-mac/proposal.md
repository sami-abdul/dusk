## Why

Flow blamed macOS folder access when the list file itself lacked read permission.

## What Changes

Report file permissions for `EACCES` on every system. Reserve the macOS folder message for `EPERM` on a Mac.

## Capabilities

### Modified Capabilities

- `flow` tells the two refusals apart in Health.

## Impact

Only `server/src/adapters/flow.ts` and `server/src/__tests__/flow-file.test.ts` change.
