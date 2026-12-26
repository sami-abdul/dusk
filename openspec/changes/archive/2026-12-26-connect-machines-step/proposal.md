## Why

Step 2 of setup moves on although a machine it lists is not connected. A machine paired through T3's link can be read but not answered, because the code is asked for on a session that may not reply. With Tailscale off, Dusk does not use T3 Connect although T3 does: it only knows `*.t3.codes`, and T3 gives machines addresses under `t3coderelay.com`. Dusk's own T3 Connect sign-in needs an ID that only T3's makers can give, so it can never work.

## What Changes

- Step 2 lists this device and every machine its T3 links to, each with its state and the reason. The main button connects all that can be connected and says how many. Setup moves on when they are connected, and only after that button. Going on without a machine is its own button.
- One press gives reading and replies. A machine that can be read and not answered says so and has one button that puts it right, or says where its T3 gives that right. Setup waits for it.
- This device counts as connected only while T3 is open on it. Reading its history alone is not enough.
- A machine that wakes up later brings its threads to the import step by itself.
- A disconnect ends this device's session in T3, stops a press that runs, and says where the person ends the access on another machine.
- LAN, Tailscale and T3 Connect are routes of one machine. The server finds them from the addresses T3 gives, uses the best that answers, moves within seconds when it stops and moves back later. Tailscale comes first, then LAN, then T3 Connect.
- T3 Connect works from the address T3 holds, or from the one the machine's own T3 reports.
- Each row says before the press over which routes it goes, and what a person needs for the first connection. A connected machine names the route in use, the ones in reserve and the better one it switches to.
- Addresses are checked in full, and no code or session goes to an address T3 did not give. Plain http over Tailscale is used only while the connection leaves over this device's own Tailscale.
- Connections shows the same machines, states and one press. Its dialog takes a pairing link first and asks for nothing it can read itself.
- The texts for a wrong link, a wrong code and another T3 on this computer say what to do next. A link that works only on the machine it was made on is named as that before it is tried.
- A machine that setup went on without, or that T3 links to later, gets one quiet card once it can be connected, with the press that connects it. After Done it is never offered again.
- This computer goes by the name its person gave it on every screen, without the `.local` a Mac adds.
- T3 lists Dusk as `Dusk on Laptop`, whichever way it was connected, and a disconnect and the removal name that entry. Before, it stood there as `Dusk`, `command-inbox` or `t3 pair`.
- A connection to another machine is renewed in its last week, with the permissions it has, so nobody has to press again each month. One that ended or that the person revoked in T3 comes back with a press alone.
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

- Shared: `packages/shared/src/contracts/environments.ts`, `environments.schema.ts`, the card that offers a machine in `alerts.ts` and `sorting.ts`, and their tests.
- Server: `server/src/t3-host/` (`transport.ts`, `setup-map.ts`, `adapter.ts`, `route-manager.ts`, `routes.ts`, `store.ts`, `types.ts`, `aggregator.ts`, a small edit in `rpc-client.ts` for the limit on links, the new `connector.ts`, `address.ts` and `pair-client.ts`, `connect.ts` deleted), `server/src/adapters/tailscale.ts`, a new `server/src/adapters/t3-links.ts`, the name of the session for T3's tools in `server/src/services/t3-mcp.ts`, the new `connect-offers.ts` and `server/src/this-computer.ts` with what reads this computer's name, the profile text in `server/src/config.ts` and `server/src/sync.ts`, and `server/src/__tests__/`.
- Web: `web/src/components/onboarding/` (step 2 and its list, the new `connect-step.ts` and `PairMachine.tsx`, `leaveConnect` and what it calls in `OnboardingFlow.tsx`, the quiet read in `flow-state.ts`, `live-sources.ts` and `environments.ts` deleted), `web/src/components/environments/`, the new `web/src/lib/machines.ts` and `web/src/hooks/use-machines.ts`, `web/src/lib/environments-api.ts`, `web/src/App.tsx`, the button on a card in `web/src/components/inbox/ConnectMachine.tsx`, and tests.
- `README.md`, `docs/t3.md`, the texts on sign-in and route order in `openspec/changes/dusk-platform-phases-1-4`, `scripts/mac-check/lib/browsers.mjs`, which goes on from step 2 on a Mac without T3, `scripts/t3-rig/lib/rig.mjs`, whose `ready` presses Connect, and `scripts/lib/remove.mjs`, which names Dusk's entry in T3 by its new label.
- Stored machines keep working. Their session is used on the addresses T3 gives, and a read-only one is put right with one press.
