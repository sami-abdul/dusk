## ADDED Requirements

### Requirement: Open pages share reads over a paired link
The server SHALL reuse a thread's newest messages for up to 30 seconds while the same connection reports no change and follows any active run. It SHALL leave checks for replies and plan readings independent of that reuse.

#### Scenario: Tools run without a message
- **WHEN** pages keep asking and the newest window still contains no messages
- **THEN** the server checks that window every 30 seconds and keeps the earlier parts until news arrives

#### Scenario: An agent keeps writing
- **WHEN** a page asks while the same run continues
- **THEN** the server returns what it has until at least one second and ten times the last read duration have passed since that read began, with a maximum wait of 30 seconds
- **AND** after news it waits at least 30 seconds and ten times the last walk's duration before repeating a walk through a silent window

#### Scenario: The run ends
- **WHEN** the link reports the end of the run
- **THEN** the next page shows the final messages even if the last read was slow

#### Scenario: A person sends a reply
- **WHEN** the next page sees a new local receipt
- **THEN** it checks the newest messages immediately
- **AND** if a page used that check before T3 accepted the reply, the next page checks again on confirmation

#### Scenario: A walk fails before any message arrives
- **WHEN** the connection changes, news arrives or the person chooses Retry
- **THEN** the next read can start over without waiting for the previous error to expire

### Requirement: A missing link does not restart a search on each poll
The server SHALL forget restored text after ten minutes without use and report an incomplete page when a command fails or a search times out.

#### Scenario: A search runs out of time
- **WHEN** the history reader shows the same masked link again
- **THEN** the page is told to try again after at least 30 seconds or ten times the last search duration, whichever is longer, even without news
- **AND** the page shows the usual fallback until restoration succeeds

#### Scenario: A page includes a sign-in link
- **WHEN** the command or paired link restored a message and the page asks for the same masked text of that same message again
- **THEN** the server checks the thread is still eligible before using the result
- **AND** a failed command waits at least 30 seconds and ten times its duration before another attempt
