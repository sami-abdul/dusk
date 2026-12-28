## Why
"Not sent" at the top of the Inbox lists every closed card that holds words of the person, whatever closed it. Words for a review that was given elsewhere stand there for good, although nothing can be done with them.

## What Changes
- Words for something that is over leave the list. They stay on their closed card with Copy, as today.
- A message that the person sent, and that stopped before the agent got it, stays in the list when its question was settled in the conversation.
- What the person or a rule put away stays in the list, as the notice says.
- The words themselves keep that they were over, so they do not come back once the closed card leaves the page's list. New words for the same card begin without it. Nothing is thrown away by itself.
- Files of such a card no longer keep the page from taking a new version, unless this window still shows the card open.

## Capabilities
### Modified Capabilities
- `inbox-replies`: which closed cards "Not sent" lists.

## Impact
Only the page: `closed-reason.ts`, `unsent.ts`, `NotSent.tsx`, `draft-store.ts`, `outgoing.ts`, `every-window.ts` and one line in `App.tsx`. The server and its routes stay as they are.
