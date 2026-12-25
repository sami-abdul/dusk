## Why

A card of due tasks or of a review takes words for an agent. Some of those words are not for an agent at all: "defer this until Monday", "close this card", "not mine". An agent in T3 cannot put a card off. It would start, look around and say so, and the card would still be there.

## What Changes

- The plan picked for tidying reads the words first, and says whether they want something done with the card itself: show it again at a time, close it, hide it, or give it another priority. The app does that at once, with the notice and Undo of the button for it, and starts no agent.
- An agent starts for what is left, as before. Words that want both, such as "approve it, then hide this", get both. The agent hears that the app does the part about the card.
- Without a picked plan, without room on it, or without an answer after eight seconds, the words go to an agent as before. The line over the box says so, and leads to the choice of a plan.
- Recent activity names what the person asked for, with their words.
- A card that is snoozed, closed or hidden takes along what its agent asks in it. Until now that question came back at once as a card of its own.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: words on a card without a thread can put the card itself off, close it, hide it or rank it.

## Impact

- `server/src/requests/card-order.ts` and `orders.ts`: the question to the plan, what its answer may do, and one move for each press
- `server/src/requests/words.ts`: what the agent hears of the part that the app does
- `server/src/index.ts`: the first step of a reply to a card without a thread, over the functions behind the buttons
- `packages/shared`: a reply says what moved, and the state says whether a plan reads such words
- `web/src/lib/card-moves.ts`, `sending.ts` and `components/request/`
