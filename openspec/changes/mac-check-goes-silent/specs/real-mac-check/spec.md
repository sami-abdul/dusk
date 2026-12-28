## MODIFIED Requirements

### Requirement: One Failure Hides No Other
The check SHALL report every point on its own and go on after a failure. Points that need a failed one SHALL be reported as not reached, never as passed. A part that breaks off or says nothing for 20 minutes SHALL be stopped with what it started, and SHALL count as failed with the reason. For a part that said nothing, the reason SHALL name each program that still ran under it, with its number, its time and its command.

#### Scenario: Two faults
- **WHEN** two independent points fail in one run
- **THEN** the result names both

#### Scenario: A part hangs or breaks off
- **WHEN** a program that a part started never answers, or the part itself ends early
- **THEN** the result names that part as failed with the points it had reported and the reason, and the parts after it run on the same Mac

#### Scenario: A part hangs in a program with a group of its own
- **WHEN** a part says nothing for 20 minutes while a program under it runs in a process group of its own
- **THEN** the result names that program, and it has ended before the next part begins

#### Scenario: A window gives no prompt
- **WHEN** a Terminal window that the check opens shows no prompt in its time
- **THEN** the point that opened it fails and says so, and no command is typed into that window
