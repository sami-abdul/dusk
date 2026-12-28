## Why

An agent often closes with several questions and one default below them. Dusk shows that default on every question of the card, each with its own "Approve default", also on one that the default says nothing about. The person reads the same sentence three times and cannot tell what a press agrees to.

## What Changes

- A default that several open questions share stands once, below the last of them. It says which questions it is for, and one press takes it for each of them that has no answer and no typed words yet.
- When the plan has read which question a default belongs to, the others show none. What the plan leaves out comes back only where it named the agent's default for no question, or named a part of it.
- The agent gets the words of a default once. Each further question has a line of its own that takes the same default, so another Dusk still knows which ones are answered.
- "Approve all defaults" goes where that one line does the same.
- A day behind "From" has no capital: "From tomorrow".

What a question is filed with stays as it is, so every answer stays with its question.

## Capabilities

### New Capabilities

### Modified Capabilities
- `ask-stands-alone`: how a card shows a default that several questions share, and what one press on it does.
- `command-inbox`: one default below a list still counts for every point until a plan has read which ones it is for.

## Impact

- `packages/shared/src/decisions.ts`: when two defaults are the same, and what a reply says for the questions that share one.
- `packages/shared/src/plain-answers.ts`: which words answer a question so plainly that nobody has to read them. It stood in `server/src/answers/numbered.ts` before, and the page needs it for the preview of a reply.
- `server/src/asks/words.ts`: a default as the agent wrote it, with the marks that are part of a name.
- `server/src/asks/reading.ts`, `on-card.ts`: which questions keep a default, and the mark of a question whose default went.
- `server/src/services/decisions.ts` and `web/src/components/decision/`: the reply, its preview, and the line on the card.
- `packages/shared/src/when-needed.ts`: "From tomorrow".
