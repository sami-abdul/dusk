## Why

Dusk says that every question an agent asks is a card. Today a question becomes one only when the message ends with the closing lines `NEEDS YOU`, `Needs operator:` and `Default:`. Agents write them where a kit or their instructions tell them to. Every other agent ends with "Which one do you want?", and the Inbox stays empty. Somebody who installs Dusk and changes nothing about their agents never sees a question of theirs.

## What Changes

- A message without closing lines that asks the person for something becomes a card, once the agent has stopped and its thread waits for nothing else. It asks with a question, or without one: "Tell me which one and I'll publish it", "To go on, I need the VAT number", "I'll wait for your go-ahead".
- The closing lines still decide alone wherever a message has them. "DONE" with a question above it is no card.
- An offer of more work once the work is done, such as "Want me to add tests as well?", is a card with a low priority that never sends an alert.
- The card closes when the person writes in the thread or the agent writes something newer. While the agent works, T3 asks something itself or a message waits in the queue, the card is off the list. It comes back when the thread stops at the same question.
- Questions from more than three days before the machine was connected stay out, or before the first start with this rule.
- Where the kit is installed, its agents write the closing lines, and nothing changes.
- Each machine's thread list says how many cards of it wait, by the same rule, for the import step of setup.
- A page in the docs has the closing lines to paste into an agent's instructions.

## Capabilities

### New Capabilities
- `plain-questions`: which messages without closing lines ask the person for something, and what their cards do.

### Modified Capabilities

## Impact

- `server/src/collectors/plain-ask.ts` (new): reads what a message asks. It knows nothing of threads or cards.
- `server/src/t3-host/asks.ts`, `aggregator.ts` and `linked-cards.ts`: a third kind of ask, next to closing lines and failed runs
- `server/src/collectors/closing-card.ts`: the card of such an ask
- `web/src/lib/closed-reason.ts`: why such a card closed
- `docs/agents.md` (new), `docs/features.md` and `README.md`
