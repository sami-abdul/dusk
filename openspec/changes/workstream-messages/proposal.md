## Why

When a review waits on Theo, the person wants to know what was said to him about it, on which channel and when. Comms keeps messages by person and never by task, and it holds only the newest ones. People seldom write a key, a link or a title to each other, so fixed rules alone find little.

## What Changes

- **A log.** Dusk keeps each message about a task, a build or a workstream, with its channel, its date and the reason it stands there. It stays when the task is done, and when the conversation has moved on.
- **Certain by rules.** A message is certain when it says itself what it is about (a key, a link, or a pull request number with its repository), or when a thread wrote it. Only words that merely look like a key stay a question.
- **Read by the picked plan.** Behind a switch in Settings ("Find what was said about your work", off until turned on or agreed to in setup), the plan picked for tidying reads recent conversations of one group at a time against that group's workstreams, open tasks and pull requests. Each message is read once by the hash of its words, with every ID and verbatim quote checked by code. What the plan finds stands without a question, and "Not about this" takes it away for good, with Undo.
- **Who is who.** The same question can propose that a waiting login on GitHub is a sender in Comms, including in a group conversation. The person confirms it once ("Is `jd-dev` Dana Reyes?"), and from then on reminders can go to that conversation.
- **A part of the panel.** "Messages" has one heading for each task with its pull requests, and under it what was said, the newest last. It comes as soon as there is something, and the panel never begins with it by itself.
- **A reminder.** Dusk writes the draft: who, what, since when and the link, in the person's last direct chat or else a group conversation where they write. Only the person sends it. Its button stands wherever the panel says that something waits on somebody else.

This is the part "What was said about a matter" of the change `workstream-builds`, which holds the shape that the server and the page share.

## Capabilities

### New Capabilities
- `workstream-messages`: which messages stand under a task, a build or a workstream, how sure that is, what the picked plan reads behind its switch, who-is-who confirmation, how long the log stays, and the draft of a reminder.

### Modified Capabilities

## Impact

- `server/src/workstreams/messages/`: a folder of its own, with tables for the log, matters, reminders, messages already read by hash, and confirmed login-to-sender matches. It reads the stored conversations and the list of workstreams, and changes neither.
- `server/src/services/automation.ts`: adds a fifth tidying part (`read_messages`), off by default until turned on in Settings or agreed to in setup, running on the picked plan alone.
- `server/src/contexts/grouping.ts`: a reminder stands in the group of the conversation it belongs to.
- `packages/shared/src/contracts/found-workstreams.ts`: `matters` and `people` beside the messages, `asFound` for taking a press back, and `WorkPersonChange` for confirming a login match.
- `web/src/components/workstreams/`: `WorkMessages.tsx` is the part "Messages" of the panel, and `RemindButton.tsx` the reminder there, under "You wait for" and beside a pull request.
- No alert is added, and nothing goes to a plan until the person agrees.
