## MODIFIED Requirements

### Requirement: The Same Check On A Person's Computer
`node scripts/t3-check/check.mjs` SHALL run the check on the computer it is called on, with the T3 versions it finds there.

#### Scenario: No T3 program
- **WHEN** the computer has no T3 program
- **THEN** the command prints one line that says how to get one, and exits without failure
