## Why

An agent often closes with several questions and one default below them. Dusk shows that default on every question of the card, each with its own "Approve default", also on one that the default says nothing about. The person reads the same sentence three times and cannot tell what a press agrees to.

## What Changes

- Where several open questions of a card have the same default, letter by letter, it stands once above the first of them, says which ones it is for, and has one button. A press there does what a press on each of these questions does today, and the agent reads the same reply as today.
- Once a plan has named the whole default for some questions, the others show none and stay open, also once these are answered. Where it named less than all of it, every question has the default, as today.
- "Approve all defaults" and the shared button leave out a question for which the person has typed something, also where its field is closed again.
- A day behind "From" has no capital: "From tomorrow".

What a question is filed with stays as it is, so every answer stays with its question.

## Capabilities

### New Capabilities

### Modified Capabilities
- `ask-stands-alone`: where a card shows a default that several questions have, and what one press on it does.
- `command-inbox`: one default below a list counts for every point until a plan has read which ones it is for.

## Impact

- `server/src/asks/reading.ts`, `on-card.ts`: which questions keep a default, and the mark of a question whose default went.
- `packages/shared/src/contracts/asks.ts`: a default that was read names the words that it was cut from, so that the page can tell two apart.
- `web/src/components/decision/`: the default above its questions.
- `packages/shared/src/when-needed.ts`: "From tomorrow".
