# whatsapp-mac Specification

## Purpose
How the app reads chosen chats from the WhatsApp desktop app on a Mac, read-only and only after consent, and turns them into Comms conversations.

## Requirements

### Requirement: Read WhatsApp On The Mac With Consent
On macOS, the server SHALL read the WhatsApp desktop app's database only after the user pressed Connect for WhatsApp. It SHALL open the database read-only for one short read at a time, SHALL NOT write to it or change its journal mode, and the sync SHALL read conversations again only when the database or its write-ahead log changed. Before the user connects, the server SHALL NOT open the database. On any other system the status SHALL say that WhatsApp needs Dusk running on the Mac where WhatsApp is installed, and nothing SHALL be read.

#### Scenario: Not connected yet
- **WHEN** the server runs on a Mac with WhatsApp installed and the user has not pressed Connect
- **THEN** the status is `not_connected` and the database is not opened

#### Scenario: Not a Mac
- **WHEN** the server runs on Linux
- **THEN** the status is `not_mac` and says Dusk must run on the Mac where WhatsApp is installed

#### Scenario: WhatsApp missing
- **WHEN** the user presses Connect on a Mac with neither the WhatsApp app nor its database
- **THEN** the status is `not_installed` and tells the user to install WhatsApp and sign in

#### Scenario: Unchanged database
- **WHEN** a sync runs and neither the database nor its write-ahead log changed since the last read
- **THEN** the server reuses the last result and does not open the database

### Requirement: Full Disk Access Guidance
When macOS refuses the read, the status SHALL be `needs_full_disk_access` and SHALL name the app to grant (the terminal that started Dusk, or the Node.js program when Dusk runs as a background service), the System Settings link, and the steps, which have the user restart Dusk and then press Try again.

#### Scenario: Permission refused
- **WHEN** the user connects and opening the database fails with a permission error
- **THEN** the status is `needs_full_disk_access`, names the app and the Node.js path, and lists the steps

### Requirement: Fail Safe On An Unknown Schema
Before reading, the server SHALL check the tables and columns it needs. When one is missing it SHALL read nothing, SHALL report `schema_mismatch` with the missing names, and SHALL keep the conversations it already stored. Optional columns SHALL be left out of the read when absent.

#### Scenario: Missing column
- **WHEN** the database has no `ZTEXT` column in `ZWAMESSAGE`
- **THEN** the status is `schema_mismatch`, names `ZWAMESSAGE.ZTEXT`, and no conversation is changed

#### Scenario: Older schema without optional columns
- **WHEN** the database lacks `ZMESSAGETYPE` and `ZWAGROUPMEMBER`
- **THEN** the chats are still read. A person's messages take the sender from the chat name, and a group's show `Group member`

### Requirement: Choose Which Chats Dusk Reads
After Connect, the server SHALL list the user's chats, people and groups, without Status or broadcast lists, newest first. The user SHALL be able to choose chats one by one or select all, where select all also covers chats that start later. Only chosen chats SHALL reach the inbox. Changing the choice SHALL remove the stored conversations of chats no longer chosen. Disconnect SHALL stop the reads, clear the choice and the consent, and remove every stored WhatsApp desktop conversation.

#### Scenario: Pick two chats
- **WHEN** the user chooses two of five chats
- **THEN** only those two chats appear in Comms after the next sync

#### Scenario: Select all
- **WHEN** the user selects all and a new chat starts later
- **THEN** the new chat appears in Comms

#### Scenario: Deselect
- **WHEN** the user removes a chat from the choice
- **THEN** its stored conversation is removed from Comms

#### Scenario: Disconnect
- **WHEN** the user disconnects WhatsApp
- **THEN** the server stops reading and removes every stored WhatsApp desktop conversation

### Requirement: WhatsApp Conversations In Comms
Each chosen chat with a message in the last 7 days SHALL be one Comms conversation on channel WhatsApp, keyed by its chat ID, with its newest 40 messages. The user's own messages SHALL be marked from WhatsApp's own sent flag. A conversation SHALL wait on the user when the other side wrote last, by the same attention rules as the vault logs. A sticker is a reaction: it does not make a conversation wait on the user, and a sticker from the user does not count as a reply.

#### Scenario: Contact wrote last
- **WHEN** the newest message in a chosen chat is from the other person
- **THEN** the conversation shows as waiting on the user

#### Scenario: User replied in WhatsApp
- **WHEN** the user's reply becomes the newest message in WhatsApp's database
- **THEN** the next sync shows the conversation as replied

### Requirement: Replies Open WhatsApp
Dusk SHALL NOT send a WhatsApp message. For a person's chat with a phone number, the reply action SHALL open `whatsapp://send` with that number and the reply filled in. For a group or a chat with no phone number, it SHALL copy the reply and open WhatsApp, and tell the user to open the chat, paste and press Send.

#### Scenario: One-to-one reply
- **WHEN** the user replies to a person whose chat ID is a phone number
- **THEN** WhatsApp opens on that chat with the reply typed in and nothing sent

#### Scenario: Group reply
- **WHEN** the user replies to a group
- **THEN** the reply is copied and WhatsApp opens, with a note to paste it into the group
