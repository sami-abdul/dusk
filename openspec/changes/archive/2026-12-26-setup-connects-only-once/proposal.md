## Why

A late review of step 2 without T3 found four faults in how automatic connection behaves:

1. A person who disconnects this device in Connections while a second step 2 tab is hidden, or before step 2 polls `paired: true`, has this device connected again without a press, erasing the stored disconnect.
2. When a second window polls after the first window's pairing failed, or when `T3_CLI_BIN` points to a missing file, step 2 hides the refusal reason and "Try again" behind "T3 Code is opening" (or a row spinner beside another machine) for 60 seconds.
3. Clicking "Go on without T3" while T3's data folder exists and it is still opening lands on step 3 ("Let Dusk tidy up") with an unpaired warning instead of skipping past it to Connectors.
4. A stale in-flight setup-map answer from step 1 or a later step that resolves after step 2 opens can move step 2 into waiting and auto-connect a T3 that was already open before step 2 was entered.

## What Changes

- The setup map marks a disconnected this-device entry with `disconnected: true`, and `POST /api/environments/connect` accepts `automatic: true` so automatic connects never reconnect a disconnected machine or clear its stored disconnect.
- The setup map marks `opening: true` on this device only while T3's files are ready and either T3 is not answering yet or its unconfigured `t3` command is missing, and never after a failed pairing attempt or for a missing configured `T3_CLI_BIN`. Step 2 enters its opening wait only when `opening` is true.
- Clicking "Go on without T3" while step 2 is in any missing state (including `opening`) goes directly to Connectors.
- Opening or returning to step 2 advances the setup-map turn counter so older in-flight setup-map answers from earlier or later steps are ignored.

## Capabilities

### New Capabilities

### Modified Capabilities
- `t3-setup`: automatic connection on step 2 respects user disconnects, shows refusal and `T3_CLI_BIN` errors immediately, skips step 3 on "Go on without T3" while opening, and ignores stale setup-map answers from other steps.
- `t3-setup-map`: the map reports when this device was disconnected by the person and when T3 here is still opening.

## Impact

- `packages/shared/src/contracts/environments.ts`: optional `disconnected` and `opening` flags on `SetupMapMachine`.
- `server/src/t3-host/setup-map.ts`, `server/src/t3-host/connector.ts`, `server/src/t3-host/routes.ts`: emit `disconnected` and `opening` on `this_device`, and honor `automatic` in `POST /api/environments/connect`.
- `web/src/lib/environments-api.ts`, `web/src/hooks/use-machines.ts`, `web/src/components/onboarding/use-missing-t3.ts`, `web/src/components/onboarding/OnboardingFlow.tsx`: pass `automatic: true` on automatic connects, check `disconnected` and `opening`, skip to Connectors on "Go on without T3", and drop older in-flight setup-map responses on entering or returning to step 2.
