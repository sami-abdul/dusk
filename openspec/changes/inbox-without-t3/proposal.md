## Why

Somebody who skips setup, or whose T3 is closed, opens the Inbox and reads "You're caught up. Nothing waits on your decision right now." Dusk reads nothing at that moment, so it cannot know that. On a phone the list only says "No open cards in this view."

## What Changes

- The server says with every state how T3 stands: connected, still connecting, not connected or offline, and the same for each machine in Connections.
- While no T3 is connected, the empty Inbox says why, with the button that leads to the fix: "T3 is not connected" and "Connect T3". On a phone the list says what a wide screen says next to it, in this case and in every other.
- While Dusk connects after a start it says "Connecting to T3". "You're caught up" waits until T3 answers.
- "You're caught up" names a machine that does not answer while another one does, because nothing new comes in from it. One that must be connected again gets its button.
- With a workspace picked, the empty Inbox says how many cards wait in the others, where it said "You're caught up".
- When Dusk left older threads out, the empty Inbox says so in plain words.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what an empty Inbox says while T3 is not connected, while a machine is offline and when threads were left out.

## Impact

- `server/src/t3-host/machine-health.ts` (new), `server/src/t3-host/routes.ts`, `adapter.ts` and `connector.ts`, `server/src/sync.ts`: how T3 stands, as `t3` in the state
- `packages/shared`: its types and schema, and which of these states are faults
- `web/src/components/health/t3-words.ts` (new): the words. The page Health takes them from there too, in a change of its own.
- `web/src/components/inbox/EmptyInbox.tsx` (new), `web/src/components/InboxView.tsx`, `web/src/components/inbox/InboxQueue.tsx`, `web/src/App.tsx`
- The requirement comes from the change `card-words-and-actions`, which no longer holds it.
