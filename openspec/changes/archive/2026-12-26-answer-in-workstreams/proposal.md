## Why

The Workstreams page said how many questions wait in a piece of work, and sent the person to Needs you to answer them. There they had to find them again among all the others, and then come back. Whoever goes through their work one piece at a time had to change the page for every answer.

## What Changes

- The panel about a workstream answers its questions. Each is the card of Needs you itself: the whole message, the choices, the conversation, the field with files and voice, the plan and the model, Done, Snooze, Hide, Open in T3 and Undo.
- With several questions a short list stands above the open one and says of each what is asked and since when. After an answer the next one opens by itself, and the card says which of them it is, such as "2 of 5".
- A question opens with what is asked and its buttons in sight, with as much of the message above them as there is room for.
- A press on the name of a group shows the questions of all its work the same way, each with the name of its workstream.
- What is answered here is gone in Needs you, on the row and in the number at the side at once, and the other way round. A draft is the same in both places.
- Rows and groups keep their places while the panel is open, so the work that a person has just answered does not run away from them.
- `A` goes into the question, and Esc leads out of it in two steps, first out of the field and then back to the row.

This change is archived after `workstream-panel-parts`, whose requirements it alters.

## Capabilities

### New Capabilities

### Modified Capabilities
- `workstreams-page`: what the panel shows of what needs the person, and when the list is put in order.

## Impact

- `web/src/components/workstreams/`: `WorkAsks`, the parts of the panel of a workstream and of a group, the keys, and the places of the list.
- `web/src/components/inbox/CardDetail.tsx` and what is in it: the same card in a narrow column.
- `web/src/lib/workstreams-list.ts`: an order that the list keeps. `web/src/lib/key-scope.ts`: whose keys count.
- `server/src/workstreams/found/service.ts`: open windows hear at once that a question was answered.
- `docs/features.md`, `docs/shortcuts.md`, `DESIGN.md`.
