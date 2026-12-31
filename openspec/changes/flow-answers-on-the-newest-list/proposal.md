## Why

A program can give a thread a new ID between two reads of the list. Flow can tell the person their answer went through while the old thread got it.

## What Changes

- Check the file after Undo and again after waiting for T3.
- Hold the answer through a file problem. Give the words back with the reason if time runs out.

## Capabilities

### Modified Capabilities

- `flow` checks where an answer belongs before sending it.

## Impact

- `server/src/adapters/flow.ts` checks the file on demand.
- `server/src/flow/answers.ts` and `server/src/index.ts` wait for that check before claim and dispatch.
- `server/src/__tests__/flow-file.test.ts`, `server/src/__tests__/flow-answers.test.ts` and `server/src/__tests__/flow-delivery.test.ts` cover timing and delivery.
- `scripts/t3-check/parts/flow.mjs` checks the messages in both threads.
- `docs/flow.md` gives setup steps and explains the wait. `server/src/__tests__/flow-list.test.ts` checks both JSON examples.

The database and the public file format stay the same.
