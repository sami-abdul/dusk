## Context

Only the newest row for a question or entry reaches the snapshot. A returned answer never closes a question.

## Decisions

Record the return time in the same write as the failure in `server/src/flow/answers.ts`. Use the original press time for older rows. Keep the existing matching rules for all other states. The optional `unsure` field in `packages/shared/src/contracts/flow.ts` and `packages/shared/src/contracts/flow.schema.ts` identifies an unconfirmed delivery.

A waiting deadline more than five seconds away means the clock moved back. Reuse the bounded timer when another server finds that row.

## Verification

Cover changed lists, late returns, upgrades, uncertain delivery and clock changes in `server/src/__tests__/flow-answers.test.ts`.
