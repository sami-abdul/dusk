## Context

The file reader calls a listener that can write to SQLite. Answer timers share that database across servers.

## Decisions

Keep listener errors separate from file errors in `server/src/adapters/flow.ts`. Retry the listener on the next poll even if the file is unchanged. In `server/src/flow/answers.ts`, allow the original timer to run before taking over a press. Clear the transport IDs of a definite failure in the same transaction that schedules its retry. Keep the record ID.

## Verification

Exercise listener failure in `server/src/__tests__/flow-file.test.ts`, and competing timers and interrupted retries in `server/src/__tests__/flow-answers.test.ts`.
