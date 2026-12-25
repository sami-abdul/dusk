## Why

The plan reads what a person answers in their own words. Two answers did not do what the person meant.

- An agent works on a card of due tasks and asks something there. The person answers in their own words, and the question went the moment the plan had read them: while the person still typed more, without a word on what closed it, and without Undo.
- "Go on without the old orders, the password is lost" settled nothing. A word that may be a password never goes to the plan, and nothing in the same sentence counted either.

## What Changes

- What an agent asks in a card of due tasks stays there while the person is still at it, like the items of any other card, also when it comes from a hidden group or falls behind 60 newer closed cards. Older open questions of the same thread stay visible while the held one waits. Then it goes with a notice ("Your answer settled this question" for personal words, or a neutral notice when a reading closed it) and Undo, which opens whichever card displays the question again. The card itself stays.
- An answer in a clause beside an independent password statement counts when it gives an explicit choice or instruction. Dependent lead-ins, bare assent or refusal, and quoted lines stay rejected.

## Capabilities

### New Capabilities

### Modified Capabilities
- `answers-read-at-once`: what the agent of a card asks goes like a card of its own, and what counts beside words on a password.

## Impact

- `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`: `CardRequest.closedAsk` for a plan-closed ask outside the capped list or hidden groups.
- `server/src/db.ts`, `server/src/requests/service.ts` (tested in `server/src/__tests__/card-requests.test.ts`): supplying the thread's newest plan-closed ask on its due card when absent from the snapshot list.
- `web/src/lib/still-open.ts`, `card-moves.ts`: what stays while somebody is at it, displaced older questions, capped-list fallback, the notice (for words and readings) and Undo target resolution. Their tests are `web/src/lib/__tests__/still-open.test.ts` and `web/src/lib/__tests__/card-moves.test.ts`.
- `server/src/answers/question.ts`, with `server/src/answers/question.test.ts`: independent password statements, explicit answer checks, and unquoted occurrence matching.
- `scripts/answer-try/cases.mjs`: four new made-up answers, and one that people read either way.
- `scripts/e2e-smoke.mjs`: a card of due tasks whose agent asks something.
