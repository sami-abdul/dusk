## Why

Somebody who skips setup, or whose T3 is closed, opens the Inbox and reads "You're caught up. Nothing waits on your decision right now." Dusk reads nothing at that moment, so it cannot know that. On a phone the list only says "No open cards in this view."

## What Changes

- While no T3 is connected, the empty Inbox says why, with the button that leads to the fix: "T3 is not connected" and "Connect T3". On a phone the list says what a wide screen says next to it, in this case and in every other.
- While Dusk connects after a start it says "Connecting to T3". "You're caught up" waits until T3 answers.
- "You're caught up" names a machine that does not answer while another one does, because nothing new comes in from it. One that must be connected again gets its button.
- With a group or a thread picked, an empty list says how many cards are outside it, where it said "You're caught up", "Nothing snoozed" or "Nothing closed".
- While the history of T3 on this computer is read, its threads count as shown, also when T3 there refuses the connection. The page Health says so too. A history that cannot be read counts no more: the Inbox said "You're caught up" next to it.
- When Dusk left older threads out, the empty Inbox says so in plain words.
- A page that is open while Dusk is started over opens setup by itself. It said "You're caught up" until somebody loaded it again.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what an empty Inbox says while T3 is not connected, while a machine is offline and when threads were left out.
- `onboarding`: setup opens in a page that was open before Dusk was started over.

## Impact

- `server/src/t3-host/machine-health.ts` and `routes.ts`
- `web/src/components/health/t3-words.ts` (new): the words about T3, which `health-words.ts` takes from there
- `web/src/components/inbox/EmptyInbox.tsx` and `empty-words.ts` (new), `web/src/components/InboxView.tsx`, `web/src/components/inbox/InboxQueue.tsx`, `web/src/App.tsx`
- `web/src/components/onboarding/useOnboardingController.ts`
- The requirement comes from the change `card-words-and-actions`, which no longer holds it.
