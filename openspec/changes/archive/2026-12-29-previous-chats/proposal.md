## Why
"New conversation" emptied the talk with the maintenance agent on every device, without a question and without Undo. Whoever pressed it could not go back to what was said, to an answer that was still under way, or to a question that waited for them.

## What Changes
- "New chat" begins a new one and deletes nothing. What is under way goes on in its own chat.
- "Previous chats", a button with a clock beside it, lists the others: how each began, when something was last said, and whether it needs the person or works. A press opens one, to read it or to go on with it.
- "Delete chat" at the end of a row takes one away, with Undo. After that its words are gone for good.
- Words go into the chat that they were written in and into no other, whichever is open by the time they arrive. A yes answers the question of its own chat alone.
- A task without a letter or a digit is no task. Small plans write two quotation marks when they mean nothing.

## Capabilities
### Modified Capabilities
- `maintenance-chat`: one open chat on every device, and the previous ones beside it.

## Impact
`server/src/maintenance/` with two new columns and indexes on its table, the contracts in `packages/shared`, the page's `lib/maintenance-chat.ts` and the panel. The talk from before stays as the open chat. An older version starts on the same store and shows all chats as one long talk.
