## Why

Setup's step 2 shows this device and the machines already paired, so a newcomer cannot see the rest of their T3 setup, and step 3's T3 snapshot reads only this device's history whenever the history reader works, so threads on paired machines such as a home server never appear. The goal is that anyone who gets Dusk's code can set it up with T3 on their own machine and see every machine they use.

T3's full environment list lives only in the T3 desktop app, encrypted with the system keychain, and no T3 method serves it. Dusk builds the map from what it can reach without T3's secrets: this device, the machines T3 links to (peer links), and T3 servers it finds on the user's tailnet when the user asks it to look.

## What Changes

- `GET /api/environments/setup-map` lists this device, every paired machine, every machine a paired T3 links to, and the T3 servers the last tailnet scan found, each with its routes (LAN, Tailscale, T3 Connect, read from each address), whether it is online, and whether it is paired.
- `POST /api/environments/scan-tailnet` runs `tailscale status --json` through an adapter, asks each online peer's T3 for its public descriptor over https, and keeps what answers. Without Tailscale it finds nothing and says nothing.
- `POST /api/environments/pair-linked` pairs a machine this device's T3 links to without a code: Dusk mints a one-time local session that may manage access, asks T3 for a pairing credential through `peerLinks.pairClient`, and pairs the machine with it over the link's address.
- Step 2 shows the whole map with a button to look on the tailnet, a Pair button for linked machines, and a code field for found ones.
- Step 3's snapshot adds the threads of every other paired machine to what the history reader reads on this device.
- No sign-in inside Dusk, no read of T3's connection catalog, no keychain access, and no T3 client ID.

## Capabilities

### New Capabilities

- `t3-setup-map`: the map of the user's T3 machines on setup's step 2, the tailnet scan, pairing through T3's peer links, and the snapshot across machines.

## Impact

- Server: new `server/src/adapters/tailscale.ts`, new `server/src/t3-host/setup-map.ts`, `server/src/t3-host/routes.ts`, `server/src/t3-host/aggregator.ts` (`thisDevice` on thread lists), `server/src/onboarding/scanner.ts` (thread scan only).
- Shared: `packages/shared/src/contracts/environments.ts` gains the map types.
- Web: new `web/src/components/onboarding/T3SetupMap.tsx`, `web/src/lib/environments-api.ts`, `web/src/components/onboarding/live-sources.ts`, `ConnectT3Step.tsx`.
- Each Pair through T3 adds one client to this device's T3 Sharing & access list, as every pairing code does.
