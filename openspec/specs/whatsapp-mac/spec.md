# whatsapp-mac Specification

## Purpose
How the app reads chosen chats from the WhatsApp desktop app on a Mac, read-only and only after consent, and turns them into Comms conversations.

## Requirements

### Requirement: Read WhatsApp On The Mac With Consent
On macOS, the server SHALL read the WhatsApp desktop app's database only after the user pressed Connect for WhatsApp. For the names of the people in the chosen chats it SHALL also read WhatsApp's contacts, its list of linked IDs and the user's own IDs from its settings, and the page SHALL say so before the user chooses the chats. It SHALL open each file read-only for one short read at a time, SHALL NOT write to it or change its journal mode, and the sync SHALL read conversations again only when one of the databases or its write-ahead log changed. Before the user connects, the server SHALL NOT open any of them. The server SHALL keep answering while macOS holds the first open to ask the user. The status SHALL carry the state and what the page needs to know about the program macOS lists, and the page SHALL put it into words, because only the page knows whether it is open on that Mac. On any other system the status SHALL be `not_mac`, the panel SHALL say that WhatsApp needs Dusk on the Mac where the user has WhatsApp, and nothing SHALL be read.

#### Scenario: Not connected yet
- **WHEN** the server runs on a Mac with WhatsApp installed and the user has not pressed Connect
- **THEN** the status is `not_connected` and no database is opened

#### Scenario: Not a Mac
- **WHEN** the server runs on Linux
- **THEN** the status is `not_mac` and says Dusk must run on the Mac where WhatsApp is installed

#### Scenario: WhatsApp missing
- **WHEN** the user presses Connect on a Mac with neither the WhatsApp app nor its database
- **THEN** the status is `not_installed` and tells the user to install WhatsApp and sign in

#### Scenario: Unchanged database
- **WHEN** a sync runs and no database nor its write-ahead log changed since the last read
- **THEN** the server reuses the last result and does not open a database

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

### Requirement: Fail Safe On An Unknown Schema
Before reading, the server SHALL check the tables and columns it needs. When one is missing it SHALL read nothing, SHALL report `schema_mismatch` with the missing names, and SHALL keep the conversations it already stored. Optional columns SHALL be left out of the read when absent.

#### Scenario: Missing column
- **WHEN** the database has no `ZTEXT` column in `ZWAMESSAGE`
- **THEN** the status is `schema_mismatch`, names `ZWAMESSAGE.ZTEXT`, and no conversation is changed

#### Scenario: Older schema without optional columns
- **WHEN** the database lacks `ZMESSAGETYPE` and `ZWAGROUPMEMBER`
- **THEN** the chats are still read. A person's messages take the sender from the chat name, and a group's show `Group member`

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

### Requirement: Names Of People In Groups
The server SHALL NOT use WhatsApp's own notes, linked IDs or chat IDs as a name, whichever column holds them. It SHALL name somebody in a group by the first of these that is a real name: the saved contact, the name of the user's own chat with them, the name they gave themselves marked with `~`, their phone number, and "Group member" with the last four digits of their ID. It SHALL look for each by the linked ID and by the phone number. A mention of a member SHALL show the same name behind the `@`, and a mention of the user SHALL show `@You`. A mention of an ID about which WhatsApp holds nothing SHALL stay as written. The names SHALL come only from entries about people in the chats that are read, and a missing file, table or column SHALL only make the name that would come from it unknown. A new name SHALL NOT change the key of a stored conversation, and conversations older than what each read covers SHALL get their names once after a start. While WhatsApp has a file with names locked, the server SHALL NOT replace a stored name by a lesser one.

#### Scenario: A note of WhatsApp's in the place of the name
- **WHEN** the group holds `+GIDDu8IGIAE=` as the name of a member who calls themselves Riley and is not saved
- **THEN** their messages show `~Riley`

#### Scenario: Nothing is known about a member
- **WHEN** two members have neither a name nor a phone number anywhere
- **THEN** they show as "Group member 0001" and "Group member 0002", by the end of their IDs

#### Scenario: Somebody is mentioned
- **WHEN** a message in a group says `@123450000000001 can you bring them?` and that is the linked ID of a saved contact Dana Reyes
- **THEN** it shows as "@Dana Reyes can you bring them?"

#### Scenario: Names arrive for a stored conversation
- **WHEN** a conversation was stored with a note for a name, was archived, and is read again
- **THEN** it has the right names and stays archived

#### Scenario: WhatsApp has the contacts locked
- **WHEN** a conversation is stored with the name of a saved contact, and WhatsApp has the contacts locked at the next reads
- **THEN** it keeps that name, and the server looks into the contacts again at a later read

### Requirement: Mentions Decide Whose Turn It Is
In a group, a conversation SHALL NOT wait on the user while its newest message speaks to somebody else by a mention, unless that message has the user's name as well, or an earlier one that was put to the user by name or by a mention is still open. A message speaks to the person it mentions when the mention opens or closes a sentence, follows a greeting, or stands before a request. In "ask @Riley" and "@Riley is late" it speaks of them. When this is in doubt, or the message also asks whether anybody can do something, it SHALL count as one to everybody. When the server does not know which ID is the user's own, only a mention of somebody who wrote in that group SHALL count as one of somebody else.

#### Scenario: The question is for somebody else
- **WHEN** the newest message in a group is "@Riley can you print the posters?"
- **THEN** the conversation does not wait on the user

#### Scenario: One message for two people
- **WHEN** the newest message in a group is "Thanks @Riley! Alex, can you send me the file?" and the user is called Alex
- **THEN** the conversation waits on the user

#### Scenario: Somebody else is only spoken of
- **WHEN** the newest message in a group is "@Riley has the keys, can you open the door?"
- **THEN** it counts as a question to everybody, and the conversation waits on the user

#### Scenario: The user was asked before
- **WHEN** "@You can you send the file?" came first and has no answer, and "@Riley can you print the posters?" came after it
- **THEN** the conversation waits on the user
