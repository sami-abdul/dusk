## Why

Somebody who sets Dusk up before they have T3 Code meets step 2 as an error. One row says "not installed" without a link, the main button is "Try again", and every later step says that this device is not connected. Nothing says what T3 Code is, why Dusk needs it, or what works without it.

## What Changes

- While no T3 is on this computer, step 2 is another screen. It says in one sentence what T3 Code is and why Dusk reads it, and its main button gets it.
- That screen looks again by itself. Once T3 Code was installed and opened, Dusk connects this computer without a press, and the usual step 2 shows it. Nothing else is connected without a press.
- "My T3 is on another computer" opens the field for a pairing link on the same screen, and says where the link comes from. It also stands on the usual step 2 while T3 on this computer is closed.
- "Go on without T3" is the way past it. A T3 that is not there is no fault: no alert, no line in Health and no notice complains about it.
- While neither a T3 nor a tool is connected, the empty Inbox says so and offers both, where it said "You're caught up".
- Connections has one calm line with the same two ways. When T3 comes after setup, Dusk connects it, says so once and asks for the plan for tidying.
- Whoever has T3 sees step 2 as before, word for word.

## Capabilities

### New Capabilities

### Modified Capabilities
- `t3-setup`: step 2 for somebody without T3, a T3 that arrives while it is open, and one that comes after setup.
- `t3-setup-map`: the map says how far T3 is set up on this computer, and that a computer that never had one misses nothing.
- `command-inbox`: what the Inbox says while nothing is connected.

## Impact

- `packages/shared/src/contracts/environments.ts`: the state `absent`, and the address to get T3 Code from. `types.ts`: `unconnected` in the snapshot
- `server/src/t3-host/connector.ts`, `machine-health.ts`, `routes.ts`, `server/src/sync.ts`, `server/src/index.ts`
- `web/src/hooks/use-machines.ts`, `useT3Arrival.ts`, `web/src/components/onboarding`
- `web/src/components/environments`: the calm line in Connections. `web/src/components/health`: the headline. `web/src/components/inbox`: the empty Inbox
- `README.md`, `docs/t3.md`: the same address for T3 Code
- What the steps after it leave out without T3 is the change `setup-steps-without-t3`, and what the empty Inbox says of a T3 that does not answer is `inbox-without-t3`.
