## MODIFIED Requirements

### Requirement: Read WhatsApp On The Mac With Consent
On macOS, the server SHALL read the WhatsApp desktop app's database only after the user pressed Connect for WhatsApp. It SHALL open the database read-only for one short read at a time, SHALL NOT write to it or change its journal mode, and the sync SHALL read conversations again only when the database or its write-ahead log changed. Before the user connects, the server SHALL NOT open the database. The server SHALL keep answering while macOS holds the first open to ask the user. The status SHALL carry the state and what the page needs to know about the program macOS lists, and the page SHALL put it into words, because only the page knows whether it is open on that Mac. On any other system the status SHALL be `not_mac`, the panel SHALL say that WhatsApp needs Dusk on the Mac where the user has WhatsApp, and nothing SHALL be read.

#### Scenario: Not connected yet
- **WHEN** the server runs on a Mac with WhatsApp installed and the user has not pressed Connect
- **THEN** the status is `not_connected` and the database is not opened

#### Scenario: Not a Mac
- **WHEN** the server runs on Linux
- **THEN** the status is `not_mac`, and the panel says to run Dusk on the Mac where the user has WhatsApp

#### Scenario: WhatsApp missing
- **WHEN** the user presses Connect on a Mac with neither the WhatsApp app nor its database
- **THEN** the status is `not_installed`, and the panel says to install WhatsApp and sign in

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
When macOS refuses the read, the status SHALL be `needs_full_disk_access` and SHALL name the program as macOS lists it, its path, and whether this version of macOS asks the user to confirm. The panel SHALL say in one line why macOS wants the permission, and SHALL show the steps as one numbered list. The current step SHALL be an open card with what to do, its one button, and a drawing where macOS shows something to look for. Every other step SHALL be one line, a done one with a button to do it again, so the user sees all steps and which one they are on. The path SHALL be copied before System Settings opens, so the user changes windows once. A press on a step's button SHALL move on to the next step, and a page that is loaded again SHALL show the same step. No step SHALL be a restart. Steps for a page opened on another device SHALL say that they are done on the Mac that runs Dusk, and SHALL have no button that only works on that Mac.

#### Scenario: Permission refused
- **WHEN** the user connects and opening the database fails with a permission error
- **THEN** the status is `needs_full_disk_access`, and the steps say to copy the program's path, open Full Disk Access, add the program with the plus button, switch it on and come back

#### Scenario: Started in a terminal
- **WHEN** Dusk was started in Terminal
- **THEN** the steps name Terminal and its path, and say to press Later when macOS asks to quit it

#### Scenario: Run by launchd
- **WHEN** launchd runs Dusk
- **THEN** the steps name `node` and the resolved path of that program

#### Scenario: macOS 27.3
- **WHEN** the Mac runs macOS 27.3 or later
- **THEN** the steps say to press Bypass System Protections, confirm each line and turn Full Disk Access on

#### Scenario: A version that leaves the program out of its list
- **WHEN** macOS 26.1 or 26.2 is to list `node`, which it does not show after it was added
- **THEN** the step says not to wait for it, because the permission counts all the same

### Requirement: Choose Which Chats Dusk Reads
After Connect, the server SHALL list the user's chats, people and groups, without Status or broadcast lists, newest first. A list the user is looking at SHALL keep its order when it is read again. The user SHALL be able to find a chat by its name or its phone number, and to choose chats one by one, all the chats a search found, or all chats, where all also covers chats that start later. Only chosen chats SHALL reach the inbox. Changing the choice SHALL remove the stored conversations of chats no longer chosen. A check in the background SHALL NOT change picks the user has not saved. When the user goes on in setup with picks not saved, setup SHALL save them first, and SHALL stay on that screen and say why when that fails. A name that a person gave themselves SHALL carry a `~` in front of it and SHALL NOT join that chat to a person of the same name in Comms. Disconnect SHALL ask once when chats were chosen, and SHALL then stop the reads, clear the choice and the consent, and remove every stored WhatsApp desktop conversation.

#### Scenario: Pick two chats
- **WHEN** the user chooses two of five chats
- **THEN** only those two chats appear in Comms after the next sync

#### Scenario: Select all
- **WHEN** the user selects all and a new chat starts later
- **THEN** the new chat appears in Comms

#### Scenario: Select all in a search
- **WHEN** the user searches and selects all that was found
- **THEN** those chats are added to the ones already chosen, and no others

#### Scenario: Thousands of chats
- **WHEN** WhatsApp holds 5,000 chats
- **THEN** the list shows at once, every chat can be reached and found, and all of them can be chosen and saved

#### Scenario: A name someone gave themselves
- **WHEN** nobody saved a name for a number and its owner calls themselves by the name of a person in Comms
- **THEN** the chat shows the number with `~` and that name, and stays apart from that person

#### Scenario: Deselect
- **WHEN** the user removes a chat from the choice
- **THEN** its stored conversation is removed from Comms

#### Scenario: A pick while a save is under way
- **WHEN** the user picks another chat before Dusk has answered the save
- **THEN** that chat stays picked and the button of the list saves it

#### Scenario: A chosen chat that WhatsApp no longer lists
- **WHEN** a chosen chat was deleted in WhatsApp
- **THEN** Clear takes it out of the choice

#### Scenario: Continue in setup with picks not saved
- **WHEN** the user picks chats in setup and presses Continue without pressing the button of the list
- **THEN** the choice is saved, setup goes on, and when saving fails it stays and the panel says why

#### Scenario: Leaving with picks not saved
- **WHEN** the user picks chats, leaves the panel without saving, such as with Back in setup, and comes back to it on the same page
- **THEN** nothing was saved and the chats are still picked

#### Scenario: WhatsApp busy while the list is shown
- **WHEN** a check finds the database busy while the user chooses chats
- **THEN** the list stays with its search and its picks

#### Scenario: Disconnect
- **WHEN** the user presses Disconnect after choosing chats, and presses it again when asked
- **THEN** the server stops reading and removes every stored WhatsApp desktop conversation

#### Scenario: Disconnect while a read is under way
- **WHEN** WhatsApp is disconnected, here or from another page, before a read or a save has its answer
- **THEN** the answer says that WhatsApp is not connected and holds no chats, and the page does not say that a choice was saved

## ADDED Requirements

### Requirement: Dusk Notices The Permission By Itself
While the panel is open and the chats cannot be read yet, the page SHALL check every 3 seconds, and at once when the user comes back to the window. It SHALL move on by itself when Dusk can read. When the user has said the permission is on and reading is still refused for 15 seconds, and only then, the panel SHALL offer Restart Dusk. After a restart that did not help it SHALL say exactly what to do for the program macOS lists.

#### Scenario: The user switches the permission on
- **WHEN** the permission takes effect while the panel is open
- **THEN** the list of chats shows without a press

#### Scenario: Reading still fails
- **WHEN** the user said the permission is on and 15 seconds of checks are refused
- **THEN** the panel offers Restart Dusk, and after the restart it is on the same step

#### Scenario: Back to a step after a restart that did not help
- **WHEN** the user goes back to an earlier step, changes something and comes to the last step again, and 15 seconds of checks are refused
- **THEN** the panel offers Restart Dusk once more

### Requirement: Every WhatsApp State Has One Next Step
For each state in which Dusk cannot show chats, the panel SHALL say what is wrong in plain words and SHALL have one next step. The states are WhatsApp not installed, installed but not signed in to, no chats yet, busy, a format Dusk does not know, any other failed read, and a permission taken away after chats were chosen. Dusk SHALL keep the chosen chats in all of them.

#### Scenario: Not signed in yet
- **WHEN** the WhatsApp app is on the Mac and has no database yet, because it was never opened or stands at its log-in screen
- **THEN** the status is `not_opened`, the panel asks the person to sign in to WhatsApp, and the next step opens it

#### Scenario: Busy
- **WHEN** WhatsApp holds its database while Dusk reads
- **THEN** the status is `busy`, and the panel says that Dusk tries again by itself

#### Scenario: Permission taken away
- **WHEN** the user switches the permission off after choosing chats
- **THEN** the panel says that macOS no longer lets Dusk read WhatsApp and that the chosen chats are kept, and shows the steps
