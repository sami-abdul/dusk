## Why

Setup's import step counts the threads of all paired machines in one number. It does not say which machine they came from, or that a machine is offline or still sending its list. A machine whose list arrives after the first answer stays out of the numbers until the person presses Scan again.

The list itself is large and has little time. T3 sends every subagent thread and every settled thread, which Dusk drops: about 14 MB for a machine with 5,000 threads. The whole list must arrive within twelve seconds of connecting. On a slow line it never does, and Dusk starts over again and again while the machine shows as offline.

## What Changes

- The scan's answer lists every machine with its name, how many threads came from it, and how far it is: read, still sending, offline, signed out or turned off.
- Dusk asks T3 to leave out idle agent-made threads and older settled ones.
- Dusk gives up on a first list only when nothing arrives for a minute. While the list arrives, the machine counts as connecting, not as offline.
- A slow line no longer passes for an offline machine: a check that gets no answer while the connection brings something changes nothing, and reads and replies wait as long as something comes, up to a limit.
- A machine whose clock is some minutes behind connects. Before, it never did.
- A newer T3 that says something new of itself, such as a new kind of address, no longer costs the connection.
- Connecting a machine sends no alert for the threads that already wait there. Each one alerted, all at once.
- While a machine is still sending its list, the import step reads again by itself, also when other machines are already shown.
- A machine that wakes up or is connected in another window while the import step is open brings its threads without a press.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: the scan names every machine, and the import step follows a machine that is still sending.
- `t3-environments`: a shorter thread list, and enough time for a long one.

## Impact

- `packages/shared/src/contracts/onboarding.ts`: `ScanPreviewResult.machines`.
- `server/src/onboarding/scanner.ts`, `server/src/t3-host/aggregator.ts`, `rpc-client.ts` and `adapter.ts`, `web/src/components/onboarding/OnboardingFlow.tsx`, and tests.
- Nothing is stored, and nothing in T3 is changed.
