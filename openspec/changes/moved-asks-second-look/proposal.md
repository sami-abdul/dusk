## Why

A person can move an item of a card to another day in their own words. A second look at this found places where the words did less than the person meant, or where nobody could tell what they had done.

- Someone presses "Yes" and types "Move the standup to Friday too." beside it. Dusk took the words for a move of this very item, so it left the button out, and the agent never got the yes.
- Someone answers the last item of a card and types that the first one shall wait until Tuesday after all. The card closed, and the first item was gone with it.
- A card that stays open because of such words did not say so. It stood there until somebody closed it by hand.
- The plan that reads the words could give an item a day that the person had never named.
- The short list of questions beside a workstream, and the list of Needs you, changed their order below the pointer when an item got another day. A press could open another question than the one aimed at.

## What Changes

- A button that is pressed always counts and always goes out, whatever is typed beside it.
- Words that may move something else keep the card open while the plan reads them. When they move an item, it stands open under its new day, also one that was answered before. When they move nothing on the card, the card closes as the buttons said.
- When nobody can read them, a card with one item goes by its button. A card with several stays open and says which words keep it, with Undo.
- Undo says that the words move nothing. A card with nothing left open closes then, and so does one whose only item they had answered.
- A day counts only when the person's words name it: a date, a weekday, "tomorrow", "in two weeks", in the languages that Dusk can check.
- In both lists a question keeps its place while a pointer, a finger or the keyboard is there.

## Capabilities

### New Capabilities

### Modified Capabilities
- `answers-read-at-once`: what words that move something do beside a button, which day counts, and what keeps its place below a hand.

## Impact

- `packages/shared/src/moves.ts`, `types.ts`, `schemas.ts`: which words move the item that they stand beside, and a card that says which words keep it open.
- `server/src/answers/`: the reading of such words, the day that they name, and Undo.
- `server/src/services/decisions.ts`, `server/src/index.ts`, `server/src/sync.ts`: the buttons that go out with them.
- `web/src/components/decision/`, `web/src/components/inbox/`: the line on the card, and what stands beside Send.
- `web/src/lib/api.ts`, `card-moves.ts`, `cardToast.ts`: Undo for such words, and the notices about a card that moved or closed.
- `web/src/hooks/useSteadyPlaces.ts`: the places in the two lists.
