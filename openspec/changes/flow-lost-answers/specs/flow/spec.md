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

### Requirement: Keep the original question with an answer
The snapshot SHALL preserve the reason on an entry press. The server SHALL refuse a new answer to the same entry while its previous answer is waiting or going.

#### Scenario: The entry asks something different
- **WHEN** an entry changes its reason while an answer is on the way
- **THEN** its first answer can come back with the original reason and words before another can replace it

### Requirement: Continue an interrupted check
The server SHALL retry when a check fails before sending and leave an unfinished attempt available for recovery when stopping.

#### Scenario: A check throws before the send
- **WHEN** the dispatch record shows no attempt to send
- **THEN** the next try can send the message
