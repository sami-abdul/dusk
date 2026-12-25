## Why

The plan reads what a person answers in their own words. Two answers did not do what the person meant.

- An agent works on a card of due tasks and asks something there. The person answers in their own words, and the question went the moment the plan had read them: while the person still typed more, without a word on what closed it, and without Undo.
- "Go on without the old orders, the password is lost" settled nothing. A word that may be a password never goes to the plan, and nothing in the same sentence counted either.

## What Changes

- What an agent asks in a card of due tasks stays there while the person is still at it, like the items of any other card. Then it goes with the notice "Your answer settled this question", the words, and Undo. The card itself stays.
- An answer that stands beside words on a password in the same sentence counts. A bare yes there still settles nothing, because it may be about the password. Neither does what hangs on it, as in "publish it when the password is gone".

## Capabilities

### New Capabilities

### Modified Capabilities
- `answers-read-at-once`: what the agent of a card asks goes like a card of its own, and what counts beside words on a password.

## Impact

- `web/src/lib/still-open.ts`, `card-moves.ts`: what stays while somebody is at it, the notice and its Undo. Their tests are `web/src/lib/__tests__/still-open.test.ts` and `web/src/lib/__tests__/card-moves.test.ts`.
- `server/src/answers/question.ts`, with `server/src/answers/question.test.ts`: which words of a sentence count.
- `scripts/answer-try/cases.mjs`: four new made-up answers, and one that people read either way.
- `scripts/e2e-smoke.mjs`: a card of due tasks whose agent asks something.
