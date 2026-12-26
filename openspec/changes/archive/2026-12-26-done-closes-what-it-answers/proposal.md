## Why

Three questions wait in one thread. The person answers two of them on their cards, one after the other, and the agent says DONE to each. The first DONE is counted for both answers. The second one counts for the whole thread, and the third question closes although nobody answered it. Seen on a real T3, and with three plain questions on main. The same happens after a question back, after a note about a draft, after a message from another agent, and on a linked machine.

A card the person opens again after such a DONE closes with the next sync, so there is no way to get the question back.

## What Changes

- A question closes when its answer goes out: on its card, or in words typed in T3. A DONE closes no question that nobody answered.
- A DONE still settles three things. The whole thread, when it answers a typed question about how things stand, such as "What's left?". A question of its own run, when nobody wrote in between. A question whose default was due, and a failure that asked for nothing, when the agent went on by itself.
- What a DONE answers is read from the run T3 names on every message.
- What an agent wrote before this version first started is read as before, so nothing comes back with the update.
- A card the person opened again, also with Undo, stays open until it is answered, or until something newer settles it. Tidying never closes it: no rule, no merged pull request, no duplicate, no newer question, no older DONE.
- A card that holds a draft and asks for more stays open when only the draft was dealt with in Comms.
- The same for cards of linked machines.

Since `asks-under-running-and-done` a conversation shows one question at a time, its newest. Several cards of one thread are then that question, what the agent asked without stopping for it, drafts that wait, and questions that the person opened again.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what a DONE closes, and a card that was opened again by hand.
- `t3-environments`: the same for the cards of linked machines.

## Impact

- `server/src/collectors/t3.ts`: the reading of a thread.
- `server/src/db.ts`, `server/src/sync.ts`, `server/src/services/automation.ts`, `server/src/services/card-dedup.ts`, `server/src/index.ts`: the time a card was opened again, and every step that closes one.
- `server/src/t3-host/asks.ts`, `server/src/t3-host/aggregator.ts`, `server/src/t3-host/linked-cards.ts`: linked machines.
- One new column on two tables, added at the start. A card in the API gains one optional field, when it was opened again.
