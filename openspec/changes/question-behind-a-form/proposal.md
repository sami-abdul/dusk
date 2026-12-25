# Nothing waits behind a card that was opened again

## Why

A thread has one card for one stop. While T3 waits for an approval, a question that its agent asked in plain words has no card, and it gets one when the person puts the card of the approval away. When the person then opens that card again, both cards are open. The next news of the thread, or a start of Dusk, took the question off the list again until the approval was decided.

Closing lines had a similar gap. When the agent asked something newer while the approval was open again, the older question closed and the newer one had no card until the approval was decided.

A question could also go behind a card that has nothing to do with it. When the run that asked a question fails, one card says both. A question that a later run asked has a card of its own, next to the report of the run that failed before it. T3 sends only the newest part of a long thread. When the agent went on by itself for long enough, T3 no longer sent the message of the question, and Dusk no longer knew which run had asked it. It then took the older failure for the question's own and took the question off the list.

When an agent needs a yes to its next step, T3 can ask for it under the ID of the approval before it, with a new time. Dusk took that for the old approval. When the person had put the old card away, the new one had no card. When the old one had been decided in T3, the card came back without an alert. And when a later run of the agent asked, neither T3's list nor a read of the thread brought the card, because Dusk kept the ID as one that was over.

## What changes

- A card that the person opened again holds nothing back. What came up while it was away stays next to it, and so does what the agent asks later.
- This is the rule that a question already had behind closing lines. It now also holds behind an approval or a form of T3, for questions, closing lines and failed runs alike.
- Dusk keeps with each question which run asked it.
- An approval or a form with a later time under a known ID counts as a new one: its card is open again, stands in front, and alerts. A card that never left the list does not ring again.

## Impact

- `server/src/t3-host/linked-cards.ts` says whether others wait behind a card, `aggregator.ts` asks it.
- `asks.ts` keeps the time of the newest asking, and the aggregator keeps when each request that is over had come up.
- The content of a question names its run. A question that is already on the list gets it with the next read of its thread, without a new card or alert.
- Nothing changes for a card that was never put away.
