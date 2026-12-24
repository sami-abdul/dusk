# Nothing waits behind a card that was opened again

## Why

A thread has one card for one stop. While T3 waits for an approval, a question that its agent asked in plain words has no card, and it gets one when the person puts the card of the approval away. When the person then opens that card again, both cards are open. The next news of the thread, or a start of Dusk, took the question off the list again until the approval was decided.

Closing lines had a similar gap. When the agent asked something newer while the approval was open again, the older question closed and the newer one had no card until the approval was decided.

## What changes

- A card that the person opened again holds nothing back. What came up while it was away stays next to it, and so does what the agent asks later.
- This is the rule that a question already had behind closing lines. It now also holds behind an approval or a form of T3, for questions, closing lines and failed runs alike.

## Impact

- `server/src/t3-host/linked-cards.ts` says whether others wait behind a card, `aggregator.ts` asks it.
- Nothing changes for a card that was never put away.
