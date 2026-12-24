## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: Read WhatsApp On The Mac With Consent
On macOS, the server SHALL read the WhatsApp desktop app's database only after the user pressed Connect for WhatsApp. For the names of the people in the chosen chats it SHALL also read WhatsApp's contacts, its list of linked IDs and the user's own IDs from its settings, and the page SHALL say so before the user chooses the chats. It SHALL open each file read-only for one short read at a time, SHALL NOT write to it or change its journal mode, and the sync SHALL read conversations again only when one of the databases or its write-ahead log changed. Before the user connects, the server SHALL NOT open any of them. On any other system the status SHALL say that WhatsApp needs Dusk running on the Mac where WhatsApp is installed, and nothing SHALL be read.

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
