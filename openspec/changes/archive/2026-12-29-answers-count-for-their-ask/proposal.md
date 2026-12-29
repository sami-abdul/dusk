## Why

Since answers are read at once, the ID of an answer names its ask, so every computer counts it for that ask alone. Four cases were left out.

- One item such as "Send the email to the client" makes the whole ask a draft. No answer to a draft was read, so an answer to that one item closed the others too on every other computer.
- The note that a draft went out names no ask. On another computer it could close a newer question.
- A "Yes" for one question, sent while the agent was still writing the next one, could close the next one when no plan could read it.
- A question with one item that was moved to another day stayed open after its answer when no plan could read that.

## What Changes

- An ask that has more than a draft is answered like any other: each line with a number settles its own item, with or without a plan. A draft alone keeps its button, and a plan reads what is written to it only when that moves it to another day.
- A note about a draft names the ask of that draft when nothing else on its card waits. Otherwise it counts for none of its items.
- An answer that names its ask closes no other one, whenever it was sent.
- A plain answer or a press on the card of a question with one item closes it, also after it was moved. The note that a draft went out closes its ask on every computer.

## Capabilities

### New Capabilities

### Modified Capabilities
- `answers-read-at-once`: the ask that an answer, or a note about a draft, counts for.

## Impact

- `server/src/answers/`: which asks can be answered in words, and an answer without a number
- `server/src/collectors/t3.ts`: words that name the ask before
- `server/src/index.ts`: the ID of a note about a draft
- `server/src/db.ts`: whether a draft is the last thing that its card waits for
