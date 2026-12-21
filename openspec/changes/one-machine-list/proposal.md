## Why

Setup's step 2 shows two lists of machines: the old map of paired machines, with its route buttons and include toggles, and the new list of every T3 machine with Pair and the tailnet scan below it. A paired machine shows in both. Setup's snapshot also folds a paired machine into a local project's workspace when the two share a name, so that machine's threads land in the wrong workspace.

## What Changes

- Step 2 shows one list of machines. Each paired machine keeps its route choice and its include toggle, the head keeps the live count, and the list keeps routes, online state, Pair, Pair with code and "Look on my tailnet". The lines and the hub go.
- The list is no longer cut at four machines.
- In the snapshot, a paired machine whose name matches a local project gets its own workspace with its own ID. Every other workspace keeps the ID it had, so saved names and merges still apply.

## Capabilities

### New Capabilities
- `one-machine-list`: step 2's single list of machines, and machine workspaces that stay apart from projects.

### Modified Capabilities

## Impact

- `web/src/components/onboarding/T3SetupMap.tsx`, `ConnectT3Step.tsx`, `environments.ts`, `onboarding.css` and their tests.
- `server/src/onboarding/scanner.ts` and its test.
- No data migration: saved workspace choices are keyed by workspace ID, and only a colliding machine gets a new one.
