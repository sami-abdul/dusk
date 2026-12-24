## Why

When a review waits on Theo, the person wants to know what was said to him about it, on which channel and when. Comms keeps messages by person and never by task, and it holds only the newest ones. So the person looks through Slack, WhatsApp and mail for it.

## What Changes

- **A log.** Dusk keeps each message about a task or a build, with its channel, its date and the reason it stands there. It stays when the task is done, and when the conversation has moved on.
- **Certain or proposed.** A message is certain when it says itself what it is about, or when a thread wrote it. Everything else is a question.
- **One press.** "Yes, about this" or "Not about this". Neither is asked twice, and both can be taken back.
- **A reminder.** Dusk writes the draft: who, what, since when and the link. Only the person sends it.

This is the part "What was said about a matter" of the change `workstream-builds`, which holds the shape that the server and the page share.

## Capabilities

### New Capabilities
- `workstream-messages`: which messages stand under a task or a build, how sure that is, how long they stay, and the draft of a reminder.

### Modified Capabilities

## Impact

- `server/src/workstreams/messages/`: a folder of its own, with two tables for the log and one for the reminders. It reads the stored conversations and the list of workstreams, and changes neither.
- `server/src/contexts/grouping.ts`: a reminder stands in the group of the conversation it belongs to.
- `packages/shared/src/contracts/found-workstreams.ts`: `asFound` for a message, as a build has it already, so that a press can be taken back.
- `web/src/components/workstreams/WorkMessages.tsx`: the messages of one task or build, and the reminder.
- No request to a tool or a plan is added, and no alert.
