## Why

An agent often goes on while a decision waits. It closes with `RUNNING`, and below that with a real `Needs operator:` line. The inbox makes cards only of `NEEDS YOU` and `FAILED`, so such a question is never shown. Nobody notices, because nothing says that something is missing. The same happens to a small wish under `DONE`.

Agents also write `Needs operator:` with nothing behind it and a list on the lines below. The card then has no question at all, and the page cuts the lines out of the message as well, so they are nowhere.

Of a thread on this computer the inbox shows up to ten questions, and of more than ten the oldest. In a thread where an agent works for days, those ten are long settled, and the newest question, the only one that counts, closes before anybody sees it. On a linked machine the same thread shows its newest question.

## What Changes

- A conversation has one question, the newest that its agent stopped for. It takes the place of every older one. The limit of ten questions for each thread is gone.
- A question that gives way closes, because the agent asked again on a newer card. Recent activity says so with Undo, and nothing rings.
- A card that the person opened again, one in Later, one with a point that they moved to another day, a draft that waits, what T3 itself asks and a failed run stay beside a newer question.
- With the update the newest question of each thread shows, if nobody answered it since, and the old ones go.
- A real `Needs operator:` line counts under every state word. "none" and its like stay no question. "nothing new" closes no question, and is one only when the agent stops with it while nothing else waits.
- What an agent asks while it goes on, or as a wish at the end of its work, has one card beside the question. A newer question that the agent stops for takes its place too.
- Under `RUNNING` the card has normal priority and no phone alert as it comes, except for a sign-in or a grant. Under `DONE` it has low priority and no such alert at all. What names a day alerts on that day.
- An agent that reports every hour fills no inbox. Everything its last message asked under `RUNNING` or `DONE` stands on that one card. The next message with such a line replaces it: what it asks again stays on the same card, with its snooze and the words typed there, and what it leaves out closes.
- What the person answered or put away does not come back with the next report.
- The day that a plan read for a question stays with it from report to report, until the plan has read the newer one.
- The list below an empty `Needs operator:` is read, numbered, with bullets or as plain lines, and so is the one below `Default:`.
- The page cuts the closing lines out of a message only when the card's decisions say all of them.
- Words typed in T3 close what an agent asks under `RUNNING` or `DONE` only when they fit it, because the agent did not stop for an answer.
- A message that holds a draft to somebody keeps a card of its own under every state word, always with the newest text.
- A question in plain words gives way to a later report that asks something, and its card goes on when the report asks the same. A quiet wish never hides it.
- All of this in the same way for the threads of this computer and of linked machines.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: which question of a conversation shows, which closing lines make a card, how reports follow each other, what alerts, and what the page leaves out of a message.
- `t3-environments`: the same for the cards of linked machines.
- `plain-questions`: what a report and a wish do to a question in plain words. That change is not archived, so its text is changed there.
- `done-closes-what-it-answers`: its scenarios with several questions in one thread. That change is not archived either, and its text is changed there.
- `answers-read-at-once`: which question the person's words are for when the agent asked something without stopping. Not archived either, and changed there.

## Impact

- `server/src/collectors/t3.ts`: the parser and the reading of a thread, now without the limit and its order.
- `server/src/collectors/closing-lines.ts`: new, turns the lines below the closing word into questions with their defaults.
- `server/src/collectors/reports.ts`: new, the rules for reports that both readers use when they file a card.
- `server/src/collectors/closing-card.ts`, `server/src/sync.ts`, `server/src/db.ts`: priority, filing, and an ask that is read in other words than before.
- `server/src/services/asked-again.ts`: new, the line in Recent activity and the cards that the limit had put away. `audit_log` has one new column for the cards that Undo opens, added at the start.
- `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`: an entry of Recent activity can name the cards it closed, and the count of questions that the limit left out is gone.
- `server/src/t3-host/asks.ts`, `server/src/t3-host/aggregator.ts`, `server/src/t3-host/linked-cards.ts`: linked machines.
- `server/src/t3-host/passing-asks.ts`: new, the reports and wishes of a linked thread.
- `server/src/services/push.ts`, `server/src/services/decisions.ts`, `server/src/index.ts`, `packages/shared/src/reply-context.ts`: alerts, priority after a partial answer, the check before an answer goes out, and the question it quotes.
- `docs/agents.md`: what a `Needs operator:` line does under each word.
- `web/src/components/rich/`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/decision/DecisionRow.tsx`: the closing lines in the message.
- `web/src/components/ActivityDrawer.tsx`, `web/src/lib/card-moves.ts`, `web/src/lib/closed-reason.ts`, `web/src/components/T3CoverageBanner.tsx`: Undo in Recent activity, the new reason, and no more word on questions that are not listed.
