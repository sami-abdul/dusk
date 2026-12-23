## MODIFIED Requirements

### Requirement: Read WhatsApp On The Mac With Consent
On macOS, the server SHALL read the WhatsApp desktop app's database only after the user pressed Connect for WhatsApp. It SHALL open the database read-only for one short read at a time, SHALL NOT write to it or change its journal mode, and the sync SHALL read conversations again only when the database or its write-ahead log changed. Before the user connects, the server SHALL NOT open the database. The server SHALL keep answering while macOS holds the first open to ask the user. On any other system the status SHALL say that WhatsApp needs Dusk running on the Mac where WhatsApp is installed, and nothing SHALL be read.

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

#### Scenario: macOS is asking
- **WHEN** macOS holds the open while its own question is on the screen
- **THEN** the status is `asking` within two seconds, every other request is answered, and no second open starts

#### Scenario: The user pressed Don't Allow
- **WHEN** the held open ends in a refusal
- **THEN** the status is `needs_full_disk_access`, and the timed checks do not open the file again for 30 seconds

### Requirement: Full Disk Access Guidance
When macOS refuses the read, the status SHALL be `needs_full_disk_access` and SHALL name the program as macOS lists it, its path, and whether this version of macOS asks the user to confirm. The panel SHALL say in one line why macOS wants the permission, and SHALL show one numbered card for each step, with one action and its button, a drawing of the program's row, and a mark on the current step. No step SHALL be a restart. Steps for a page opened on another device SHALL say that they are done on the Mac that runs Dusk.

#### Scenario: Permission refused
- **WHEN** the user connects and opening the database fails with a permission error
- **THEN** the status is `needs_full_disk_access`, and the cards say to open Full Disk Access, copy the program's path, add it with the plus button, switch it on and come back

#### Scenario: Started in a terminal
- **WHEN** Dusk was started in Terminal
- **THEN** the cards name Terminal and its path, and say to press Later when macOS asks to quit it

#### Scenario: Run by launchd
- **WHEN** launchd runs Dusk
- **THEN** the cards name `node` and the resolved path of that program

#### Scenario: macOS 27.3
- **WHEN** the Mac runs macOS 27.3 or later
- **THEN** the cards say to press Bypass System Protections, confirm each line and turn Full Disk Access on

### Requirement: Choose Which Chats Dusk Reads
After Connect, the server SHALL list the user's chats, people and groups, without Status or broadcast lists, newest first. The user SHALL be able to choose chats one by one, all the chats a search found, or all chats, where all also covers chats that start later. Only chosen chats SHALL reach the inbox. Changing the choice SHALL remove the stored conversations of chats no longer chosen. A check in the background SHALL NOT change picks the user has not saved. Disconnect SHALL stop the reads, clear the choice and the consent, and remove every stored WhatsApp desktop conversation.

#### Scenario: Pick two chats
- **WHEN** the user chooses two of five chats
- **THEN** only those two chats appear in Comms after the next sync

#### Scenario: Select all
- **WHEN** the user selects all and a new chat starts later
- **THEN** the new chat appears in Comms

#### Scenario: Select all in a search
- **WHEN** the user searches and selects all that was found
- **THEN** those chats are added to the ones already chosen, and no others

#### Scenario: Deselect
- **WHEN** the user removes a chat from the choice
- **THEN** its stored conversation is removed from Comms

#### Scenario: Disconnect
- **WHEN** the user disconnects WhatsApp
- **THEN** the server stops reading and removes every stored WhatsApp desktop conversation

## ADDED Requirements

### Requirement: Dusk Notices The Permission By Itself
While the panel is open and the chats cannot be read yet, the page SHALL check every 3 seconds, and at once when the user comes back to the window. It SHALL move on by itself when Dusk can read. When the user has said the permission is on and reading is still refused for 15 seconds, and only then, the panel SHALL offer Restart Dusk. After a restart that did not help it SHALL say exactly what to do for the program macOS lists.

#### Scenario: The user switches the permission on
- **WHEN** the permission takes effect while the panel is open
- **THEN** the list of chats shows without a press

#### Scenario: Reading still fails
- **WHEN** the user said the permission is on and 15 seconds of checks are refused
- **THEN** the panel offers Restart Dusk, and after the restart it is on the same step

### Requirement: Every WhatsApp State Has One Next Step
For each state in which Dusk cannot show chats, the panel SHALL say what is wrong in plain words and SHALL have one next step. The states are WhatsApp not installed, installed but never opened, no chats yet, busy, a format Dusk does not know, any other failed read, and a permission taken away after chats were chosen. Dusk SHALL keep the chosen chats in all of them.

#### Scenario: Never opened
- **WHEN** the WhatsApp app is on the Mac and has no database yet
- **THEN** the status is `not_opened`, and the next step opens WhatsApp

#### Scenario: Busy
- **WHEN** WhatsApp holds its database while Dusk reads
- **THEN** the status is `busy`, and the panel says that Dusk tries again by itself

#### Scenario: Permission taken away
- **WHEN** the user switches the permission off after choosing chats
- **THEN** the panel says that macOS no longer lets Dusk read WhatsApp and that the chosen chats are kept, and shows the steps
