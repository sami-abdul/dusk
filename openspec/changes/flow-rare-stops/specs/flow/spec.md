## ADDED Requirements

### Requirement: Retry work after reading
The server SHALL keep reading and report file health independently of failures in the listener.

#### Scenario: The database is busy
- **WHEN** a listener cannot save the new thread names
- **THEN** the next poll retries the listener even if the file has not changed

### Requirement: Leave a fresh press alone
A second server SHALL leave a waiting press to its original timer until the press is overdue.

#### Scenario: Two servers have different lists
- **WHEN** a server with an older list looks for abandoned answers near the end of Undo
- **THEN** the original server still decides where the press goes

### Requirement: Remember only possible sends
The server SHALL clear a transport mark after a definite failure before delivery and keep it when a message might have left.

#### Scenario: Interrupted retry
- **WHEN** the server dies checking T3 before a second try
- **THEN** the first try's definite failure cannot prevent a later send
