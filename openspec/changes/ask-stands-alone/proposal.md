## Why

An agent often asks for several things in one message. The card showed them as rows with the same buttons, "Approve default" and "Something else", and the person had to go back to the message to find out what a row was about, which words answer it, and where the text stands that they are to send. "Not now" said nothing about when, so what was put off to Tuesday stood among the things for today.

The picked plan can now read what an agent asks (`plan-reads-the-asks`): each thing as an item of its own, with the answers that the agent named and what it points at. Nothing on the page showed that.

## What Changes

- Each thing that an agent asks stands in a box of its own that needs nothing else to be understood: what is asked, what it is about, until when, what happens without an answer, the text for somebody, the link or the file it points at, and its own answers in the words of the agent.
- With one question in view, one press sends. With several, a press chooses, and one Send takes all chosen answers along in one message. The words that go out stand on the card before they do.
- An answer that reaches somebody or cannot be taken back opens a strip with the agent's own words and the answer, and goes out with the second press there. A plan can ask for that press, and the rules ask for it too where the plan sees no reason.
- "Not now" asks until when: tomorrow, Monday, a day to pick, or without a day. The question stays open and stands under that day in Needs you, with Undo, and the agent gets the day in words.
- While the plan reads a message, a quiet line holds the place of the answers, so no button changes or moves under a finger.
- What only an earlier message of the conversation asks for is one folded line, "Asked before".
- A line in the reply box that begins with the number of a question shows on that question, and the button chosen there lets go.
- One question in the conversation, on a phone and in a narrow column, has no head of its own.
- What later words of the agent settle folds with those words and says "Settled", and a question says beside its answers when one of them was refused or waits.
- An approval carries the words of the default that the card showed, so it never approves another plan.

## Capabilities

### New Capabilities
- `ask-stands-alone`: how the card shows what an agent asks, one thing at a time, and what a press does.

### Modified Capabilities
- `command-inbox`: the requirement for the rows of a card, in the text that `card-words-and-actions` and `inbox-reply-followups` give it.

## Impact

- `web/src/components/decision/`: `DecisionPanel.tsx`, `DecisionRow.tsx` and `logic.ts` with one list of answers for a question that was read and one that was not. New: `RowButton.tsx`, `GrowingInput.tsx`, `BroughtBox.tsx`, `OnceMore.tsx`, `NotNow.tsx`, `useSteadyAsk.ts`.
- `web/src/components/composer/`, `web/src/components/inbox/`, `web/src/lib/hand.ts`: the reply box, the card and its dock.
- `packages/shared/src/contracts/`, `packages/shared/src/decisions.ts`, `packages/shared/src/schemas.ts`: `until` on "Not now" and its words, `askedBefore` and `onceMore` on an item, `asDefault` on an answer.
- `server/src/services/decisions.ts`, `server/src/answers/`, `server/src/index.ts`, `server/src/collectors/t3.ts`: the day of a "Not now" goes the way of a day in the person's own words (`answers-read-at-once`), with the same store, the same Undo and the same line on the row.
- Older pages keep working: a "Not now" without a day is what it was, and the new fields are optional.
- Out of scope: what the plan reads and when (`plan-reads-the-asks`), and the days of the list (`asks-by-day`).
