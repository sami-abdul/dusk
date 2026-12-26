## Why

A card of due tasks, or of a review, has a box to type in. Whoever types there what to do, such as "close the first one and move the rest to today", hears that no thread is linked to the card and that no agent waits for an answer. The words lead nowhere, though every connected machine has agents that could do it.

## What Changes

- Words on a card without a thread start an agent with them. The agent gets the words as its order, and the card as data: each task with its key, title, state, day, owner and link, or the review with its link. It also gets how far it may go and when it is done.
- The box says before the send which machine, project, plan and model the agent gets, and the person can change each of them there. The machine is the one the app runs on, or the first linked one that starts threads. The project is the one where the work on these tasks happens. The plan and the model are those picked for tidying, or T3's own for new threads where those cannot start one. The rights are always T3's own for new threads.
- The card then belongs to that thread. It says that an agent works on it, shows the conversation and takes the agent's questions. More words go to the same thread.
- When the agent stops, the tool is read again. Tasks that are done or not due any more leave the card, and an empty card closes by itself.
- One press starts one agent, also after a second press, a reload, or an answer of T3 that got lost.
- A card with somebody's message has no such box. It says that the answer goes to that person, in Comms.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what a card without a thread offers, what its agent gets, and how the card goes on with that agent.
- `t3-environments`: how such a start happens once, and how later words reach its thread.

## Impact

- `server/src/requests/`: the text for the agent, the kept requests, the place where one starts, and the card as the page shows it
- `server/src/index.ts`: `POST /api/cards/:id/reply` takes words for a card without a thread, with the place where they start an agent
- `server/src/t3-host/`: more words to a thread that no ask waits in, and how a started thread stands
- `packages/shared`: a card names its request and the place where one would start
- `web/src/components/request/`, `CardDetail.tsx`, `InboxQueue.tsx`, `useCardReply.ts`, `useOutbox.ts`
