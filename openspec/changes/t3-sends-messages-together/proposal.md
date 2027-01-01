## Why

T3 can send several messages in one WebSocket frame. The contract check misses answers in a list. Dusk asks for no compression, but if it receives a list it drops the connection or misses the pairing code.

## What Changes

- Read each message in order on both connections and in the contract check.
- Keep compression off and use the same setting in the check.

## Capabilities

### Modified Capabilities

- `t3-environments` covers single messages and lists from T3.

## Impact

- `server/src/t3-host/rpc-client.ts` and `server/src/t3-host/pair-client.ts` share the reader in `server/src/t3-host/transport.ts`. Requests stay the same.
- `server/src/__tests__/t3-contract.ts` reads both forms and checks the running and completed rows of the same turn. `server/src/__tests__/t3-messages.test.ts` checks all three readers.
