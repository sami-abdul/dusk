## Why

Step 2 of setup moves on although a machine it lists is not connected. A machine paired through T3's link can be read but not answered, because the code is asked for on a session that may not reply. With Tailscale off, Dusk does not use T3 Connect although T3 does: it only knows `*.t3.codes`, and T3 gives machines addresses under `t3coderelay.com`. Dusk's own T3 Connect sign-in needs an ID that only T3's makers can give, so it can never work.

## What Changes

- Step 2 lists this device and every machine its T3 links to, each with its state and the reason. The main button connects all that can be connected and says how many. Setup moves on when they are connected. Going on without a machine is its own button.
- One press gives reading and replies. A machine an earlier build paired for reading only says so and has one button that puts it right.
- LAN, Tailscale and T3 Connect are routes of one machine. The server finds them from the addresses T3 gives, uses the best that answers, moves within seconds when it stops and moves back later. Tailscale comes first, then LAN, then T3 Connect.
- T3 Connect works from the address T3 holds, or from the one the machine's own T3 reports.
- Addresses are checked in full, and no code or session goes to an address T3 did not give. Plain http over Tailscale is used only while the connection leaves over this device's own Tailscale.
- Connections shows the same states and the same one press.
- **BREAKING** Dusk's own T3 Connect sign-in is gone, with its routes, its tab, its texts and `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID`. It never worked for anyone.

## Capabilities

### New Capabilities
- `machine-connections`: what each machine's state is, how one press connects it, and how its routes are found, checked and switched.

### Modified Capabilities
- `t3-setup-map`: the map carries each machine's state and T3's links before this device is connected, and pairing through T3's links asks for replies too.
- `t3-environments`: linked machines connect with one press from Connections.
- `t3-setup`: what step 2 says, and going on without a machine.
- `portable-setup`: step 2 moves on only when its machines are connected.
- `one-machine-list`: rows with states and one button each, in place of route buttons and an include toggle.

## Impact

- Shared: `packages/shared/src/contracts/environments.ts`, `environments.schema.ts` and their tests.
- Server: `server/src/t3-host/` (`transport.ts`, `setup-map.ts`, `adapter.ts`, `route-manager.ts`, `routes.ts`, `store.ts`, `types.ts`, `aggregator.ts`, a small edit in `rpc-client.ts`, a new `connector.ts`, `connect.ts` deleted), `server/src/adapters/tailscale.ts`, a new `server/src/adapters/t3-links.ts`, and `server/src/__tests__/`.
- Web: `web/src/components/onboarding/` (step 2, its list and state, `live-sources.ts`, `leaveConnect` in `OnboardingFlow.tsx`), `web/src/components/environments/`, `web/src/lib/environments-api.ts`, `web/src/App.tsx`, and tests.
- `README.md`, the texts on sign-in and route order in `openspec/changes/dusk-platform-phases-1-4`, `scripts/` checks that press the main button of step 2.
- Stored machines keep working. Their session is used on the addresses T3 gives, and a read-only one is put right with one press.
