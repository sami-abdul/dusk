## ADDED Requirements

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
