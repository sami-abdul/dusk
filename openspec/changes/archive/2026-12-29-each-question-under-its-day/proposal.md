## Why

An agent can ask three things in one message: one for now, one for tomorrow and one for Tuesday. The card stands under Today with all three. The person sees questions that have time in the list for today, and nothing under the days that they are for.

## What Changes

- In the list a card has one row for each day heading that its open questions stand under. A row looks like a card of its own and counts its own questions.
- Opened, a row shows the conversation and its own questions. One quiet line names the others and leads to them.
- An answer, words, files, a recording and "Close" belong to the row that they were given on. The other rows stay as they are.
- "Today", the number at Needs you and the alerts for a day go by these rows.

What is about the card as a whole stays so: its group, its priority, Snooze, Hide and a tick in Select. The notice of a move says when questions for other days went along.

A card without days, with one question, of due tasks, of a review, of an alert or of a mail has one row, as before. So has a card under Later and under Closed.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: where a card with questions for several days stands, and what one of its rows shows, sends, closes and counts.

## Impact

- `packages/shared/src/when-needed.ts`: `rowsOfCard`, the one function that makes the rows. The list, the counts, the keys, the links, the alerts and the open card use it.
- `web/src/components/InboxView.tsx`, `inbox/`, `decision/useDecisionDraft.ts`, `lib/draft-store.ts`: rows in place of cards in the list, and what is typed, attached or chosen by row.
- `server/src/index.ts`: a reply says which questions it was written under, and one new route closes questions without telling the agent.
- `server/src/services/alert-days.ts`, `push.ts`: an alert for each later day of a card.

A card is stored as before, one for each message, with its answers by the places of its questions.
