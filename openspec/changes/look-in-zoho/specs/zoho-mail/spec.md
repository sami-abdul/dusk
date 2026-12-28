## ADDED Requirements

### Requirement: One Pause For All Who Read The Mailbox
When Zoho asks to be left alone, everything in Dusk that reads the mailbox by itself SHALL wait as long as Zoho says, or a minute when it does not say, whoever had asked. A reply that the person sends and a check in Settings SHALL still be tried. When the person wants the mailbox read now, or signs in again, the pause SHALL end.

#### Scenario: A look asks too often
- **WHEN** Zoho answers a look with "too many requests" and ten minutes
- **THEN** neither a look nor the timer of the Inbox asks Zoho in these ten minutes
- **AND** what waits in Comms stays there
