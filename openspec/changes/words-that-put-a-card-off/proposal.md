## Why

A card of due tasks or of a review takes words for an agent. Some of those words are not for an agent at all: "defer this until Monday", "close this card", "not mine", or "make this urgent". An agent in T3 cannot put a card off. It would start, look around and say so, and the card would still be there.

## What Changes

- Words typed in the reply box of a card without a thread go through the same maintenance reader as the maintenance chat (`server/src/maintenance/question.ts` and `CardsHand`), scoped strictly to that one open card (`put_off`, `close`, `hide`, `priority`, and `agent`).
- When the words ask for a card change, the app applies it over the same functions as its buttons, with the same notice, Undo, and Recent activity entry (`youAsked`), and starts no agent when nothing else is wanted.
- When an agent is also needed, only the person's own words go to T3 (never plan-invented text), with a note below the line that the app handles the card part, and the card moves only once the agent accepts.
- `card_orders` records each press once so retries after a lost answer or Undo never double-move a card.
- Without a picked plan, without room on it, without an answer within fifteen seconds, or with attached files, the words go to an agent as before, and the line above the box explains this and links to the tidying plan choice.
- A retry of a card-start press checks `outOfSight` before starting an agent when the card, its project, or one of its tasks was hidden meanwhile.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: words on a card without a thread can put the card itself off, close it, hide it, or change its priority through the single maintenance reader, and retries check whether the card, its project, or its tasks were hidden meanwhile.

## Impact

- `server/src/maintenance/cards.ts` and `server/src/requests/orders.ts`: single-card view, allowed card-box actions, `cardOrderFromMeant`, and `card_orders` idempotency
- `server/src/requests/words.ts`, `service.ts`, `due-cards.ts`, and `server/src/index.ts`: `appDoes`/`NO_HOLD` notes, `readsCardWords`, `areGone`, `keepTasks`, `outOfSight`, and `replyWithoutThread` wiring
- `packages/shared/src/types.ts` and `schemas.ts`: `CardMoved` and `readsCardWords`
- `web/src/lib/api.ts`, `outgoing.ts`, `card-moves.ts`, `sending.ts`, `web/src/components/request/`, `PromptComposer.tsx`, `CardDetail.tsx`, and `InboxView.tsx`
