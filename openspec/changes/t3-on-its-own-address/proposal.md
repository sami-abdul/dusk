## Why

T3 Connect can make a local plan lookup, settlement or answer depend on an internet relay even when T3 is running beside Dusk.

## What Changes

Use the local server when T3 advertises a loopback origin. Check the identity of the server before sending anything private and notice a restart before the next call.

## Capabilities

### Modified Capabilities

- `t3-environments` uses the local tool server for a local origin.

## Impact

- `server/src/adapters/t3-install.ts` reads the origin alongside the run identifier.
- `server/src/services/t3-mcp.ts` chooses the tool address and handles the session.
- `server/src/__tests__/t3-local-mcp.test.ts` checks the address, identity and restart cases.
- `scripts/t3-check/parts/endings.mjs` exercises T3 Connect with real T3 programs. `scripts/t3-check/README.md` lists the check.
- `docs/t3.md` describes the route.
