## ADDED Requirements

### Requirement: The first browser failure survives an interrupted retry
Before the second browser attempt starts, the runner SHALL log and save the step name and one short error line from the first failure. The group that includes the browser SHALL have 13 minutes for the run step and 16 for the job. Other limits SHALL stay unchanged.

#### Scenario: The second try never finishes
- **WHEN** the browser fails once and the run step ends during the retry
- **THEN** the commit status names the first failed step and says the second try did not finish
- **AND** the answer includes the short error message

#### Scenario: The second try finishes
- **WHEN** the second try passes or fails
- **THEN** its result replaces the unfinished retry and the usual reporting rules apply
