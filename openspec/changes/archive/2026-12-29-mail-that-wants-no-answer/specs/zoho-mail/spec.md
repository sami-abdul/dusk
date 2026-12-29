## ADDED Requirements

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
