## Why

An agent often goes on while a decision waits. It closes with `RUNNING`, and below that with a real `Needs operator:` line. The inbox makes cards only of `NEEDS YOU` and `FAILED`, so such a question is never shown. Nobody notices, because nothing says that something is missing. The same happens to a small wish under `DONE`.

Agents also write `Needs operator:` with nothing behind it and a list on the lines below. The card then has no question at all, and the page cuts the lines out of the message as well, so they are nowhere.

## What Changes

- A real `Needs operator:` line counts under every state word. "none" and its like stay no question.
- Under `RUNNING` the card has normal priority and no phone alert, except for a sign-in or a grant. Under `DONE` it has low priority and never an alert.
- An agent that reports every hour fills no inbox. Everything the last `RUNNING` message of a thread asks for stands on one card. The next message with such a line replaces it: what it asks again stays on the same card, with its snooze and the words typed there, and what it leaves out closes.
- What the person answered or put away does not come back with the next report.
- The list below an empty `Needs operator:` is read, numbered, with bullets or as plain lines, and so is the one below `Default:`.
- The page cuts the closing lines out of a message only when the card's decisions say all of them.
- Words typed in T3 close such a question only when they fit it, because the agent did not stop for an answer.
- A message that holds a draft to somebody keeps a card of its own under every state word, always with the newest text.
- A question in plain words gives way to a later report that asks something, and its card goes on when the report asks the same. A quiet wish never hides it.
- All of this in the same way for the threads of this computer and of linked machines.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: which closing lines make a card, how reports follow each other, what alerts, and what the page leaves out of a message.
- `t3-environments`: the same for the cards of linked machines.
- `plain-questions`: what a report and a wish do to a question in plain words. That change is not archived, so its text is changed there.

## Impact

- `server/src/collectors/t3.ts`: the parser and the reading of a thread.
- `server/src/collectors/closing-lines.ts`: new, turns the lines below the closing word into questions with their defaults.
- `server/src/collectors/reports.ts`: new, the rules for reports that both readers use when they file a card.
- `server/src/collectors/closing-card.ts`, `server/src/sync.ts`, `server/src/db.ts`: priority, filing, and an ask that is read in other words than before.
- `server/src/t3-host/asks.ts`, `server/src/t3-host/aggregator.ts`, `server/src/t3-host/linked-cards.ts`: linked machines.
- `server/src/t3-host/passing-asks.ts`: new, the reports and wishes of a linked thread.
- `server/src/services/push.ts`, `server/src/services/decisions.ts`, `server/src/index.ts`, `packages/shared/src/reply-context.ts`: alerts, priority after a partial answer, the check before an answer goes out, and the question it quotes.
- `docs/agents.md`: what a `Needs operator:` line does under each word.
- `web/src/components/rich/`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/decision/DecisionRow.tsx`: the closing lines in the message.
