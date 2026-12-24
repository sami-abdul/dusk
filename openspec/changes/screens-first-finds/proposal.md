## Why

A person who did not know Dusk used it for a day. Four things on the screens beside the inbox misled them or spoke in words from inside:

- Settings said "Done" beside "Summarize who waits", and next to it "Pick a plan to get summaries". Nothing had been done, and without a plan nothing could be.
- Recent activity showed `marked_done_in_inbox` and `hidden_by_operator`, and cut each title right before the word that said whether the card was closed or opened again. No entry led anywhere.
- The sample card in setup had tests, a risk and a count of decisions. Their first real card had a title, a conversation and a reply box. They could not tell which "safe defaults" the sample approved, nor whether the rule it let them write was real.
- By keyboard they often could not see where they were: about forty controls draw no ring, because of one word in their styles.

## What Changes

- A part of tidying that can do nothing now says what it waits for, and nothing else: no "Done", no last run, no button. It is not run, and leaves no entry under "Recent runs". What an earlier version stored of such runs goes.
- Recent activity begins each entry with what happened ("Done", "Hidden", "Reopened", "Snoozed", "Replied"), gives the title two lines, says times and reasons in words, names a plan and a model as the plan list does, and opens the card or the conversation that an entry is about. What an earlier version wrote of cards that were closed, hidden, snoozed or opened again is shown in the same words.
- The sample card is built like a real one: a head line, the agent's message marked "Needs you", and the reply box. Each question shows its safe default. After teaching a rule it says that this was a sample and no rule was saved.
- The ring that marks the control the keyboard is on shows on every control.

The words beside the sample card stay as they are, and so does everything that tidying does when it has a plan.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what tidying says while it waits, recent activity, and the ring for the keyboard.
- `onboarding`: the sample card.

## Impact

- `packages/shared/src/types.ts`, `schemas.ts`: `waitsFor` on a tidying task.
- `server/src/services/automation.ts`: the tasks that wait.
- `server/src/activity.ts`, `server/src/index.ts`, `server/src/db.ts`: the words of the records.
- `web/src/components/AutomationSettingsView.tsx`, `ActivityDrawer.tsx`, `App.tsx`, `web/src/index.css`.
- `web/src/components/onboarding/sample-inbox.ts`, `DuskDemoCard.tsx`, `onboarding.css`.
