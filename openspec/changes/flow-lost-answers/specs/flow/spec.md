## ADDED Requirements

### Requirement: Keep a returned answer
The server SHALL keep the latest returned answer with its words for seven days from the return, even if the question disappears or the entry changes. For a row without a return time it SHALL use the press time.

#### Scenario: The server starts after a weekend
- **WHEN** a Friday press comes back unsent on Monday
- **THEN** it remains visible for seven days starting on Monday or until another answer replaces it

#### Scenario: A question disappears
- **WHEN** a question goes away before delivery
- **THEN** the returned answer says nothing went out if that is certain
- **AND** an unconfirmed delivery keeps its warning and sets `unsure` to true

### Requirement: Recover after a clock rollback
A second server SHALL pick up waiting rows whose deadlines are farther ahead than the full Undo interval.

#### Scenario: The server that accepted the press stops
- **WHEN** the clock moves back an hour and the other server looks for abandoned presses
- **THEN** it waits at most one more Undo interval and delivers the answer once
