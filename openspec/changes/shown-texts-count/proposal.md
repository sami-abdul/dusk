## Why

An agent can show a draft through T3 and then ask whether to send it. The plan misses that draft because T3 files it as a step. It can also miss a request for a password and read the answer.

## What Changes

Read the text that T3 showed as context on an existing card. Keep the next replies private after a request for access.

## Capabilities

### Modified Capabilities

- `asks-read-by-the-plan` includes the text on the first reading.
- `plan-looks-itself` finds it throughout local history and in the four newest parts over a link.

## Impact

Only the server reads these steps. The conversation, notifications and lists stay as they are.

- `server/src/shown-text.ts` recognises successful results. `server/src/collectors/t3.ts` reads local steps. `server/src/t3-host/adapter.ts`, `server/src/t3-host/conversation.ts`, `server/src/t3-host/rpc-client.ts` and `server/src/t3-host/types.ts` read them across a link.
- `server/src/t3-host/aggregator.ts` and `server/src/asks/endings.ts` protect replies in background checks.
- `server/src/index.ts`, `server/src/asks/context.ts`, `server/src/asks/question.ts`, `server/src/asks/reader.ts` and `server/src/asks/reading.ts` keep the text as context and protect replies.
- `server/src/look/local-thread.ts`, `server/src/look/linked-thread.ts`, `server/src/look/look.ts` and `server/src/look/looker.ts` find the text and reopen it.
- `packages/shared/src/contracts/asks.ts`, `packages/shared/src/contracts/asks.schema.ts` and `server/src/comms/message-for-person.ts` allow a draft with no source message.
- `server/src/__tests__/shown-text.test.ts`, `server/src/__tests__/fixtures/linked-machine.ts` and `server/src/__tests__/look-thread.test.ts` check both readers.
- `server/src/__tests__/stand-in-t3.ts`, `server/src/__tests__/t3-contract.ts`, `scripts/t3-check/parts/looks.mjs`, `scripts/t3-rig/machine/agent.mjs`, `scripts/t3-rig/machine/codex.mjs` and `scripts/t3-rig/machine/steps.mjs` check the two T3 routes and the cards.
