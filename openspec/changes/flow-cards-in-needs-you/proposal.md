## Why

A question of the list has a card in Needs you, but nobody can answer it there. The card offers Close, Priority and Hide, which the server refuses, and sends the person to the page of Flow.

## What Changes

- A question opens in Needs you as the same card as on the page of Flow, with its answers, its field and "Not now".
- Its row says where the question belongs, what is asked in short and how old it is.
- An answered question leaves the list at once and comes back with Undo, with the words that were typed.
- A question that leaves the list says so and closes. It stays while somebody writes on it.
- Four repairs of the page of Flow: Delete shows all that it takes and says that it is final, a late "Sent" names its question, and a question whose thread changed counts as another one.
- Every text of the list is shown letter by letter, and a long word breaks.
- A press waits for the newest list, and an old list takes no answer.
- A card that opens by itself takes no press at first, so a double press answers one card and not two.

## Capabilities

### Modified Capabilities

- `flow-questions`: the row and the open card.
- `flow`: what Delete takes, late notices and a change of the thread.

## Impact

The web app, three more fields on the server's card, and `docs/flow.md`. Who has no list loads none of it. No new dependency.
