## Context
The newest messages can all be scheduled checks. A later request has its own place in the inbox.

## Decisions
Use the same selection for local and linked threads. Keep the existing handling of messages before the ask. Ask the same plan about the cited lines together and remember refused pairs by their hashes. A missing or invalid answer leaves the row open. With consent to check missed questions, keep a later request under its message ID and full text hash. Mark the handover with the quote so only that request can appear alongside an older card after a restart. Use the existing tick, activity entry and Undo.

## Risks
A long history takes extra reads. Check for a free turn first. Read up to 247 messages per page so that messages, runs and turn items fit together in one history read. No evidence from a program can settle a row.
