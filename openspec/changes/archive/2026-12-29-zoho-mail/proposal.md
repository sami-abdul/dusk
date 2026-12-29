## Why

People whose mail is at Zoho see it in Dusk only when something else writes it into their notes, hours late, and cannot answer it there. Zoho lets no app register itself, so the one-press sign-in of other tools is not possible. It does let a person make a client for their own programs, a "Self Client", which works the same on a laptop, a server and a phone.

## What Changes

- Zoho Mail is a tool of its own in setup and in Settings, after Outlook. The person makes a Self Client once and pastes its ID, its secret and a code. Dusk exchanges the code, renews the session by itself and ends it on Disconnect.
- Mails in the Inbox that wait for an answer stand in Comms with their whole text, opened or not. They go once the person answered anywhere, or once they leave the Inbox.
- A reply goes out from Comms with the five seconds of Undo, once or not at all.
- Dusk marks nothing as read. Zoho does not say whether reading a text does that, so Dusk tries it on one mail before it reads others.
- A mail that the person's notes hold as well stands there once, in the group that the note names.
- Outlook stays as it is.

## Capabilities

### New Capabilities
- `zoho-mail`: connecting a Zoho mailbox, what of it waits, and answering it

### Modified Capabilities
- `connector-setup`: Outlook is its own tool, and Zoho Mail is offered beside it

## Impact

- `packages/shared`: the tool's id, the fixed list of regions, the values of the form
- `server/src/connectors/zoho/` and `sign-in/sessions.ts`, which now also holds sessions that a code began
- `server/src/linked-accounts/`: `zoho-mail.ts`, `mail-text.ts` and the reply
- `server/src/comms/noted-mails.ts` joins a mail with its note
- `web/src/components/connectors/ZohoForm.tsx`, the logo and the words in Comms
