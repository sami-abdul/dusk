## ADDED Requirements

### Requirement: A Zoho Mailbox Connects With the Person's Own Client
Dusk SHALL connect a Zoho mailbox with a client ID, a client secret and a code of a Self Client that the person made. The form SHALL hold the steps in their order, with the link to the console of the region they picked and a button that copies the rights. It SHALL send these values only to the fixed addresses of that region, and SHALL send a code once. The row SHALL name the mailbox that Zoho itself holds, never one that Zoho fetches from elsewhere. Every failure SHALL say what to do, and SHALL leave the client ID and the secret in the form.

#### Scenario: Connected
- **WHEN** the person pastes the three values and presses Connect
- **THEN** the row says that kim@northwind.example is connected

#### Scenario: The code ran out
- **WHEN** Zoho does not take the code
- **THEN** the form asks for a new one, and the ID and the secret are still there

#### Scenario: Another region
- **WHEN** the picked region does not know the client
- **THEN** the form says so and asks where they open Zoho Mail

#### Scenario: No right to read
- **WHEN** the code was made without a right that reading needs
- **THEN** nothing is connected, the session is ended, and the form says to paste all rights

### Requirement: The Session Lasts and Stays Secret
Dusk SHALL renew the session shortly before its hour is over, once for all who read, and never more often than Zoho allows. A session that is still good SHALL be used after a restart. An answer that asks to wait, and no answer, SHALL raise no alert. A session that Zoho refuses SHALL raise one, and the person SHALL then need only a new code. The secret and both tokens SHALL stand in the encrypted store alone, and the code nowhere. Disconnect SHALL end the session at Zoho and remove all of it.

#### Scenario: Three readers at once
- **WHEN** three reads need a session that runs out
- **THEN** Zoho gets one request for a new one

#### Scenario: Ended at Zoho
- **WHEN** the person ended the session at Zoho
- **THEN** one card asks to sign in again, and a new code alone connects the mailbox again with all that waited there

### Requirement: What Waits in the Inbox
A conversation SHALL wait when its newest mail stands in the Inbox and comes from somebody else, whether it was opened or not. When a mailbox is connected, of the mail that is there only the unread ones among the newest 30 SHALL come in, and everything that arrives later. A conversation SHALL go once the person answered it anywhere, from any of their addresses, or once it left the Inbox, and a new mail SHALL bring it back. One that went SHALL come back without a new mail only when the sent mail is known back to its time and shows no answer. After a start, a new sign-in or a gap Dusk SHALL read the sent mail back once to those that stand in the Inbox, ten pages at most, and nothing else SHALL wait for that. A reply from Dusk SHALL account for one sent mail, the nearest in time that no other reply accounts for, and every other one counts by its own time. It SHALL stay one conversation when Zoho gives it a thread ID later. One that is no longer on the first page SHALL stay until a look at the Inbox shows that it left. Mails that programs write SHALL NOT come in. A mail without a text SHALL stand with its subject, and an empty reply SHALL leave the mail before it waiting. The time from which mail counts SHALL belong to the mailbox: signing in again to the same one keeps it, another mailbox or a connection after a Disconnect begins anew. After a pause Dusk SHALL read back to the time of its last good look. A list that cannot be read whole SHALL close nothing.

#### Scenario: Opened on the phone
- **WHEN** the person opened a mail that came after the connection and did not answer it
- **THEN** it still waits in Comms

#### Scenario: Answered in Zoho
- **WHEN** the person answers in Zoho from another address of theirs
- **THEN** the conversation no longer waits

#### Scenario: Many mails at once
- **WHEN** 45 mails arrived while Dusk was off
- **THEN** all 45 come in, and each stays until it is answered or leaves the Inbox

#### Scenario: Signed in again
- **WHEN** Zoho ended the session, a mail came and was opened on the phone, and the person signs in again to the same mailbox
- **THEN** that mail waits in Comms

#### Scenario: Archived and put back
- **WHEN** a mail that nobody answered is moved out of the Inbox and back, and Dusk started anew in between
- **THEN** its conversation waits again

#### Scenario: Answered long ago
- **WHEN** the person answered a mail in Zoho, wrote more than 30 others since, and Dusk starts anew or they sign in again
- **THEN** the conversation stays away

#### Scenario: A list that does not answer
- **WHEN** the list of sent mail or the longer list of the Inbox fails or stops before its end
- **THEN** nothing leaves Comms in that look

### Requirement: Nothing in the Mailbox Changes by Reading
Dusk SHALL call no address that changes a mail. Before it reads the texts of unread mails it SHALL read one and look whether that one is still unread. The one SHALL stand on Zoho's list of unread mails itself, and Dusk SHALL note that today's try is used before it begins. Only when the mail stands on that list again afterwards SHALL others be read. After anything else, an error too, Dusk SHALL show the first lines of unread mails, say so in the tool's row, and try again with one mail a day later. A text SHALL come without the mail quoted below it, without scripts, and without loading a picture.

#### Scenario: Reading marks a mail
- **WHEN** the mail that Dusk tried is marked as read afterwards
- **THEN** no other unread mail is opened, and the row says that only the first lines show

#### Scenario: The try breaks off
- **WHEN** Zoho hands out the text of that mail and then does not answer, or Dusk starts anew
- **THEN** no other unread mail is opened for a day

### Requirement: A Mail Stands There Once
A mail that the person's notes hold as well SHALL be one row, the one that can be answered, in the group that the note stands in. They SHALL be the same when the note's account is this mailbox and the message ID or thread ID is the same, or, where the note has none, the sender and the time to the millisecond, if exactly one mail fits and no other note is about it. The subject alone SHALL never join two.

#### Scenario: A note without an ID
- **WHEN** a note of the same mailbox has the same sender and the same time
- **THEN** one row stands in Comms, in the group of the note

#### Scenario: Two mails of one moment
- **WHEN** a note without an ID fits two mails, or one that another note names
- **THEN** nothing is joined, and the row of the note stands too

#### Scenario: A note of another mailbox
- **WHEN** a note of another mailbox has the same sender, time and subject
- **THEN** both rows stand

### Requirement: One Reply, to One Address
A reply SHALL be sent and not saved as a draft, with the moment for Undo and the slide for an agent's words that other tools have. It SHALL go to the address that the mail names for answers, else to its sender, and to nobody else. An address SHALL never come out of a name. It SHALL come from the address that the mail came to when Zoho lets the person send from it, else from the main one. Right before, Dusk SHALL ask with four requests at most whether the mail is among the newest 400 of the Inbox, and whether the person wrote in its conversation after it. When the mail is not there or they did, nothing SHALL go out. The request that sends SHALL be made once, whatever comes back. It SHALL count as sent only when Zoho's answer says "success" and names no error.

#### Scenario: The right to reply is missing
- **WHEN** the code was made without the right to send, and the person answers
- **THEN** nothing goes out, their words stay in the reply box, and it says which right is missing and how to add it

#### Scenario: Answered in Zoho meanwhile
- **WHEN** the person answers in Zoho while a reply waits its five seconds
- **THEN** the reply does not go out, its words come back, and the box says that they wrote in this conversation after this mail
