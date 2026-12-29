# zoho-mail Specification

## Purpose
How a person connects a Zoho mailbox, what of it waits for them, and how they answer it.

## Requirements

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

### Requirement: One Pause For All Who Read The Mailbox
When Zoho asks to be left alone, everything in Dusk that reads the mailbox by itself SHALL wait as long as Zoho says, or a minute when it does not say, whoever had asked. Dusk SHALL look at the pause before each of these questions, also in the middle of a reading. Of several pauses the longest one SHALL count, and one that Zoho asked for in answer to an earlier sign-in SHALL NOT touch that of the present one. An end that is more than an hour off SHALL NOT count, since it comes from a clock that was set back. A reply that the person sends and a check in Settings SHALL still be tried. When the person wants the mailbox read now, or signs in again, the pause SHALL end.

#### Scenario: A look asks too often
- **WHEN** Zoho answers a look with "too many requests" and ten minutes
- **THEN** neither a look nor the timer of the Inbox asks Zoho in these ten minutes
- **AND** what waits in Comms stays there

#### Scenario: A pause in the middle of a reading
- **WHEN** the Inbox has its first list and a look is told to wait ten minutes
- **THEN** the Inbox asks for nothing more in these ten minutes

### Requirement: An Error Beside An Empty List Is A Failed Read
An answer of Zoho that names an error or a failure SHALL count as a failed read, also with the status 200 and an empty list beside it. Nothing that waits in Comms SHALL leave because of it.

#### Scenario: An error with the status 200
- **WHEN** Zoho lists the sent mail with the status 200, an error and no mails
- **THEN** what waits in Comms stays, and the next look asks again

### Requirement: Lists Are Known by Their Headers, Unread Too
While the texts of unread mails may not be read, Dusk SHALL try with one unread mail whether reading only its headers leaves it unread. The trial SHALL be apart from the one for texts, SHALL be noted before it begins, and SHALL happen at most once a day. Only when that mail stands on Zoho's list of unread mails again SHALL Dusk read the headers of the others. A mail whose headers say that a program or a list sent it SHALL NOT come in, and one that already stands there with its first lines SHALL go. When the trial does not succeed, everything SHALL stay as without it.

#### Scenario: A newsletter that nobody opened
- **WHEN** reading headers leaves mails unread and a new unread mail names an address to unsubscribe
- **THEN** no card and no row in Comms comes, no plan is asked, and the mail is still unread

#### Scenario: Headers mark a mail too
- **WHEN** the tried mail is marked as read afterwards
- **THEN** no headers of another unread mail are read for a day, and the mails show their first lines

### Requirement: Whether the Person Ever Wrote to a Sender
For each new mail Dusk SHALL find out whether the person wrote in its conversation or ever sent a mail to its sender, with one search per new mail and the rights that are there. A mail of theirs SHALL count in whatever folder it lies. It SHALL say "never" only when Zoho answered whole, its search has shown that it finds sent mail, and it found no mail of anybody but the sender. A "never" SHALL NOT be kept for the next mail. Otherwise it SHALL stay open. When Zoho fails to answer this twice, or asks twice to wait, the mail SHALL come in without it, and a later look SHALL find it out where it can. No address SHALL stand in a log.

#### Scenario: Written to long ago
- **WHEN** the person sent a mail to the sender a year ago
- **THEN** the sender counts as somebody they wrote to

#### Scenario: Written to since
- **WHEN** the person wrote to a stranger after their first mail, and then many others
- **THEN** the next mail of that sender comes from somebody they wrote to

#### Scenario: Zoho's search does not find sent mail
- **WHEN** a search for the recipient of a mail that was sent brings nothing
- **THEN** it stays open for every sender whether the person wrote to them
