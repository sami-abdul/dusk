## 1. Shared contract
- [x] 1.1 Add `CardMoved` and `readsCardWords` to `packages/shared/src/types.ts` and `schemas.ts`

## 2. Single-reader server path and hidden-group retry guard
- [x] 2.1 Add `cardBoxCan`, `oneShown`, and `cardOrderFromMeant` to `server/src/maintenance/cards.ts`
- [x] 2.2 Add `server/src/requests/orders.ts` reusing `maintenancePrompt` and `meantBy` with a 15s timeout and `card_orders` idempotency
- [x] 2.3 Add `keepTasks` in `server/src/due-cards.ts`, `appDoes`/`NO_HOLD` notes in `server/src/requests/words.ts`, and `readsWords`/`areGone`/`outOfSight` in `server/src/requests/service.ts`
- [x] 2.4 Wire `cardOrders`, hidden-group guards, `outOfSight`, and `readsCardWords` into `replyWithoutThread` in `server/src/index.ts`

## 3. Web UI notices and plan hint
- [x] 3.1 Add `sayMoved` in `web/src/lib/card-moves.ts` and handle `result.moved` and `NO_ASK` stopped wording in `web/src/lib/sending.ts`
- [x] 3.2 Expose `isRead` in `useAgentStart.ts` and update `AgentStartLine.tsx`, `PromptComposer.tsx`, `CardDetail.tsx`, and `InboxView.tsx`

## 4. Tests and verification
- [x] 4.1 Add unit and integration tests for `CardOrders`, `replyWithoutThread`, `outOfSight`, `requestWords`/`moreWords`, `sayMoved`, `sending`, and `AgentStartLine`
- [x] 4.2 Run shared build, typecheck, targeted tests, OpenSpec validation, and GitHub CI
