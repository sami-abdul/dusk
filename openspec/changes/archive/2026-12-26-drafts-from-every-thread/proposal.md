## Why

A draft that an agent writes in a thread reaches Comms only through the history reader on the computer Dusk runs on. A person without that reader never sees a draft in Comms, not even one from their own computer, and pressing "Mark sent" there could not work for them. A draft in a thread of a linked machine never shows in Comms for anybody. In the Inbox it shows only when its message ends by asking for something, and then as plain text, without the person and the channel it is for.

## What Changes

- A draft shows in Comms under the person it is for, whichever machine its thread runs on and whichever way Dusk read it: through the history reader, or over T3's own connection.
- One piece of code finds the drafts in a thread. Both ways use it, so they name, keep and retire a draft alike.
- A draft counts once, also when both ways bring it, and also when one of them shows it with a masked link or token.
- A linked card for a draft knows its draft, so Comms and the Inbox show one draft, not two.
- A message can hold several drafts, also for one person. Each shows by itself and with its own words, in Comms and on its card, and the card stays until none of them waits.
- The drafts of a very long message are read from all of its words. One of which a part is missing says so, and can be read but not copied or confirmed.
- Confirming a draft, or asking for a change, reaches the thread on its own machine, with the same questions first as for a draft on this computer. Without the reader it works for this computer's own threads too.
- A machine that is taken out of Connections, or turned off there, takes its waiting drafts along. They come back with the machine.

## Capabilities

### New Capabilities
- `drafts-from-every-thread`: drafts from the threads of every machine, in Comms and in the Inbox, read one way and answered in their own thread.

### Modified Capabilities

## Impact

- Server: a new file for the drafts of a thread in `server/src/collectors/`, which `t3.ts`, `closing-card.ts` and the link share; a new keeper of linked drafts in `server/src/t3-host/`; small hooks in `aggregator.ts`, `asks.ts`, `linked-cards.ts`, `routes.ts`, `adapter.ts`, `sync.ts`, `db.ts` and `index.ts`; `comms/linked-work.ts` for the threads of a person.
- Web: how Comms pairs a draft with its card, the draft box on a card, a draft that is cut off, and the line on Health and in the Inbox about what was left out of T3's history.
- Checks: a new part of the check on a real T3, `drafts`.
- Some things change for a computer whose history reader works, too:
  - The answer to a change that a person asked for takes the place of the old draft.
  - The question about a draft ends when a newer version takes its place and asks nothing. One about several drafts ends with the last of them.
  - A draft far back in its thread is no longer dropped because of a newer one about something else.
  - Two drafts for one person in one message both show.
  - Drafts in a list end where the next one begins, and a name with no words below it is no draft.
  - A very long message is read a second time for its drafts.
  - One look at a thread files at most its newest 500 drafts.
- Left as it is: a draft that a person goes back over in T3 stays in Comms until the agent writes the next one or is done, or the person puts it away. It cannot be marked as sent.
