## Why

A program can change a question without changing its ID. During Undo, an answer can then go to a question the person never saw. Two other places can remove marks from a title or ignore a second press of Done.

## What Changes

Check the question, choices, advice and recipient at each step of delivery. Keep the words when an answer comes back. Show Flow names as written and let Done close successive rows of one card.

## Capabilities

### Modified Capabilities

- `flow` checks an answer against what the person read.
- `command-inbox` keeps names intact and accepts consecutive presses of Done.

## Impact

- `packages/shared/src/flow.ts`, `packages/shared/src/contracts/flow.ts`, `packages/shared/src/contracts/flow.schema.ts`, `server/src/flow/answers.ts`, `web/src/components/flow/FlowCard.tsx`, `web/src/lib/flow-sending.ts`
- `web/src/components/InboxView.tsx`, `web/src/lib/card-moves.ts`, `web/src/components/ActivityDrawer.tsx`
- `packages/shared/src/contracts/maintenance.ts`, `packages/shared/src/contracts/maintenance.schema.ts`, `web/src/components/maintenance/`, `web/src/lib/maintenance-chat.ts`
- `docs/flow.md` explains when a wording change returns the answer.
- Tests in `server/src/__tests__/`, `web/src/lib/__tests__/`, `web/src/components/__tests__/`, `web/src/components/flow/__tests__/`, `scripts/e2e-smoke.mjs`.
