## Why

Two people do not get their second computer into Dusk today, and nothing tells them why.

Somebody whose computers are signed in to the same T3 Connect account sees one computer on step 2. T3 has to link the two before Dusk can list the other one, and no screen says so. Where a text does say how to reach a computer, it names Tailscale alone, although a link over T3 Connect works as well.

Somebody with two computers on one home network makes a pairing link in T3 and pastes it. T3's address there is plain http, so Dusk refuses the link and names three other kinds of address. T3's own app connects over the same address. Whether others on that network may read along is for the person to decide.

## What Changes

- One line under the list on step 2: "A computer is missing? Link it in T3: Settings, Environments, Linked environments. It shows up here by itself."
- T3 Connect stands beside Tailscale wherever step 2 names a way to reach a computer.
- A pairing link to a plain http address on a home network gets one question in place of the refusal: "This network is not encrypted. Others on it could read along or use this connection. Connect anyway?" Nothing is sent to that address before the person says yes, and the yes counts for that one address.
- Everything else that is refused today stays refused.

Each of the two is a commit of its own, so either can be taken out again without the other.

## Capabilities

### New Capabilities

### Modified Capabilities
- `t3-setup-map`: the line under the list.
- `machine-connections`: T3 Connect in what a row or an answer says, and the question for plain http on a home network.

## Impact

- `web/src/components/onboarding/T3SetupMap.tsx`, `PairMachine.tsx`, `web/src/components/environments/AddEnvironmentModal.tsx`
- `server/src/t3-host/address.ts`, `routes.ts`, `connector.ts`, `adapter.ts`
- `packages/shared/src/contracts/environments.ts`: the yes in a request to pair and in a route, and the mark of the refusal
- `docs/t3.md`
- `COMMAND_INBOX_ALLOW_INSECURE_LAN` and `allowInsecureLan` stay as they are.
