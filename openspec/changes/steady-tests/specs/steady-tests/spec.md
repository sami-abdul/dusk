## ADDED Requirements

### Requirement: The Suite Passes On A Slow Or Busy Computer
`pnpm test` SHALL pass on a computer with two processor cores and 4 GB of memory, and on one whose cores other programs keep busy, with the test runner's own time limits.

#### Scenario: An older laptop
- **WHEN** a person runs `pnpm test` with two cores and 4 GB
- **THEN** every test passes, and passes again on the next four runs

#### Scenario: Other programs are busy
- **WHEN** other work keeps the cores busy while the suite runs
- **THEN** every test still passes

### Requirement: Tests Wait For Events
A test SHALL wait for the event it checks, or move a clock it owns. It SHALL NOT sleep for a guessed time, and SHALL NOT carry a longer time limit to get past slow work.

#### Scenario: Nothing should happen
- **WHEN** a test checks that something does not happen
- **THEN** it first waits until the work that could cause it has ended, and then checks

#### Scenario: Something should happen later
- **WHEN** a promise is about what happens after some time
- **THEN** the test moves the clock past that time instead of waiting

### Requirement: Speed Tests Count Work
A test that guards speed SHALL count work, such as calls, rows read or steps taken, and SHALL NOT compare elapsed time with a limit.

#### Scenario: The old fault returns
- **WHEN** the slow code the test was written for is put back
- **THEN** the test fails on every computer, fast or slow

### Requirement: Any Hour, Any Date, Any Time Zone
A test SHALL give the same answer at every hour, on every date and in every time zone. One whose data carries a date that the code compares with today SHALL set the clock itself.

#### Scenario: A late run on the last day of the year
- **WHEN** a person runs the suite a few minutes before midnight on 31 December, in any time zone
- **THEN** every test gives the answer it gives at noon in June

### Requirement: One Test, One Promise
Each test SHALL check one promise, and its name SHALL say what a person gets.

#### Scenario: A test fails
- **WHEN** a person reads the name of a failed test
- **THEN** they know what stopped working without opening the file or a review
