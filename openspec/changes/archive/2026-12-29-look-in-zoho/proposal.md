## Why

With the agreement for connected tools, a look finds what a request leaves out in Outlook, Slack, Missive, WhatsApp and the notes. A person whose mail is at Zoho has connected it for Comms, and the look still passes it by.

## What Changes

- A connected Zoho mailbox is a place that a look can search, in the Inbox, the sent mail, the archive and every folder that the person made.
- A mail that is found comes with its conversation. Whose it is, who wrote it and what stays out go by the rules that all chats and mails share.
- Nothing is marked as read. Until Dusk knows that reading a text leaves a mail unread, a mail that the person has not opened counts with its first lines alone.
- When Zoho asks to wait, the look and the Inbox both do, whichever of them had asked.

## Capabilities

### New Capabilities

### Modified Capabilities
- `look-in-chats`: Zoho Mail is one of the places
- `zoho-mail`: one pause for all who read the mailbox

## Impact

- `server/src/look/chats/zoho.ts` (new) and its line in `index.ts` there
- `server/src/linked-accounts/zoho-reading.ts` (new), and `reading` in `index.ts` there, which now also knows Zoho
- `server/src/connectors/zoho/account.ts` and `linked-accounts/zoho-mail.ts`: the pause
- The agreement in Settings speaks of chats and mail and names no single service, so its words stay
