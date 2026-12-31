## Context

The page and the server share the rules for where a question stands. Only the server reads the current file and talks to T3.

## Goals / Non-Goals

Protect Undo across restarts and keep one delivery per press. Leave Comms and the page alone.

## Decisions

Use SQLite transactions in `server/src/flow/answers.ts` to reserve a press and claim its delivery. Look up the entry again before sending. Use the existing note check and dispatch record in `server/src/index.ts`. Publish the newest applicable answers through `server/src/sync.ts`. Test the queue and the API in `server/src/__tests__/flow-answers.test.ts` and `server/src/__tests__/flow-delivery.test.ts`.

## Risks / Trade-offs

A command can leave without an acknowledgement. Check for its message before another try and tell the person when delivery remains uncertain.

A first read from a sleeping share can outlast server startup. Start it in the background and report the delay in `server/src/adapters/flow.ts`. Test the server during that read in `server/src/__tests__/flow-api.test.ts` and recovery in `server/src/__tests__/flow-file.test.ts`.
