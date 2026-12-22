## Why

Dusk gets WhatsApp today only from markdown logs that a separate bridge writes into the operator's vault, and the connectors catalog lists a "WhatsApp Bridge" whose sign-in points at a placeholder address. A person who clones Dusk and sets it up on their own Mac has neither, so WhatsApp never reaches their inbox. The operator accepted a Mac plan on 21 Dec: with the user's permission, Dusk reads new messages from the WhatsApp desktop app's own local database, and replies by opening WhatsApp with the reply filled in for the user to press Send.

## What Changes

- A read-only reader for the WhatsApp desktop app's database on the Mac (`~/Library/Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite`). It opens the file read-only for one short read at a time, never writes to it, never changes its journal mode, and reads again only when the file or its write-ahead log changed. It checks the tables and columns it needs first and stops with a plain message naming what is missing when this WhatsApp version differs.
- Dusk reads nothing until the user presses Connect. It then tells the user when macOS blocks the read and how to grant Full Disk Access to the app that runs Dusk.
- After Connect, a chat picker lists the user's chats with a way to select all. Only the chosen chats reach the inbox. Settings shows the same picker so the choice can change later, and Disconnect stops the reads and removes the WhatsApp conversations Dusk stored.
- Chosen chats feed the Comms inbox through the same attention rules as the vault logs. A conversation waits on the user when the newest messages are from the other person.
- Replies: Dusk never sends. For a one-to-one chat with a phone number it opens `whatsapp://send` with the phone and the reply filled in. For a group, or a chat with no phone number, it copies the reply and opens WhatsApp, and the user pastes it into the chat.
- On any system other than macOS, the integration says it needs Dusk running on the Mac where WhatsApp is installed.
- The placeholder "WhatsApp Bridge" catalog entry is removed from the OAuth catalog and its in-card nudge. The vault log intake in `server/src/collectors/comms.ts` and its freshness check keep working on hosts that have a vault.

## Capabilities

### New Capabilities

- `whatsapp-mac`: reading chosen WhatsApp chats from the desktop app's local database on the Mac, with consent, a chat picker and a reply that the user sends.

### Modified Capabilities

None. The connectors catalog loses an entry that never worked; no stated requirement changes.

## Impact

- Server: new `server/src/adapters/whatsapp-mac.ts` (reader), new `server/src/whatsapp/` (settings, intake and routes under `/api/whatsapp`), `server/src/sync.ts` (one intake step), `server/src/index.ts` (wiring), `server/src/db.ts` (delete stored WhatsApp rows by conversation), `server/src/connectors/catalog.ts` (entry removed).
- Shared: new `packages/shared/src/whatsapp.ts` with the API types and the reply-link rule.
- Web: new `web/src/components/whatsapp/` (status, Full Disk Access help, chat picker), Settings, Connectors shows it, the Comms view offers Open in WhatsApp for these conversations, the nudge chip loses its WhatsApp Bridge rule.
- No migration: the settings live in the existing `meta` table. WhatsApp's database is never written.
