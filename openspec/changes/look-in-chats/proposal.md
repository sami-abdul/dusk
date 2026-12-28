## Why

A look searches the thread back to its first message. What a request leaves out often stands somewhere else: in a chat with the person it goes to, in a mail, or in the notes. The card then says that nothing was found, though the person wrote it themselves.

## What Changes

- With the agreement for connected tools, a look also searches WhatsApp on the Mac, Slack, Missive, Outlook and the notes of this computer, back to the first message.
- It reads only what Dusk may read today. Nothing is written, sent or marked as seen, and no account gets a wider access.
- A chat of another client than the card's stays out, and so does every chat that the person did not choose.
- Slack and Missive have no search for this. Dusk reads them back in parts, at a pace that leaves the Inbox its turn, and the look goes on where it stopped.

## Capabilities

### New Capabilities
- `look-in-chats`: what a look reads in chats, mail and notes, whose it is, who wrote it, and what stays out.

### Modified Capabilities

## Impact

- `server/src/look/chats/` (new): one file for each place, and what they share
- `server/src/adapters/whatsapp-mac.ts`: a search over the chosen chats, and the messages around one
- `server/src/linked-accounts/index.ts`: a way to read a connected account for a look
- `server/src/look/places.ts` and `look.ts`: a place that is still reading
- `server/src/index.ts`: the places join the look
