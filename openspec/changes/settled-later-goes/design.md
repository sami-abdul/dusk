## Context
The newest messages can all be scheduled checks. A later request has its own place in the inbox.

## Decisions
Use the same selection for local and linked threads. Keep the existing handling of messages before the ask. Check the cited lines together. A line can occur twice, so use its position in the original message to find the words around it. Mask those words before trimming them and include them in the hash of a refusal. An action the agent takes by default always needs the person’s word. A missing or invalid answer leaves the row open. The reading identifies a later message. With consent, the ending check reads up to that message and decides whether it asks anything. Share a check by thread, message ID and full text hash before counting a turn. Check the newest two first. Keep the same allowance of twelve checks an hour and a hundred a day. Mark the handover with the quote so only that request can appear alongside an older card after a restart. Use the existing tick, activity entry and Undo. After a failed check keep the reading visible and retry after two, ten, thirty and then sixty minutes. Store a second unusable answer separately from a valid empty quote. Neither produces a new card, and only the valid answer can clear the old request.

## Risks
A long history takes extra reads. Check for a free turn first. Read up to 247 messages per page so that messages, runs and turn items fit together in one history read. No evidence from a program can settle a row.

## Later
- Decide how to recognise a default action that already happened.
- Check pasted mail headers with the shared quotation rule when it lands.
