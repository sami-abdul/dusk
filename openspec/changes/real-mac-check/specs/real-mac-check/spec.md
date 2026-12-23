## ADDED Requirements

### Requirement: Setup Is Checked On A Real Mac
The repository SHALL carry a check that runs on a clean Mac and does what a person does there: unpack the archive, run the README's blocks as they are written, open Dusk in Chrome and in Safari's engine, and go through setup. It SHALL read the blocks from the README itself, so a README that no longer works fails the check.

#### Scenario: The README works
- **WHEN** the check runs on a clean Mac
- **THEN** each block of the README's setup section runs in zsh in the order written, Dusk answers on its address, and setup opens in both browsers

#### Scenario: The README is wrong
- **WHEN** a block of the README's setup section fails, or a section the check follows is gone
- **THEN** the check names that block or section as failed

### Requirement: One Failure Hides No Other
The check SHALL report every point on its own and go on after a failure. Points that need a failed one SHALL be reported as not reached, never as passed.

#### Scenario: Two faults
- **WHEN** two independent points fail in one run
- **THEN** the result names both

### Requirement: Quiet, Safe And Public Runs
A run SHALL end green and publish its outcome as the commit status `dusk/mac`, unless the repository's setting asks for red runs. It SHALL use no secret and no account, SHALL give a fork nothing, SHALL use only GitHub's own actions pinned to a commit, and SHALL NOT run in a private repository. It SHALL NOT store T3's program in the repository, a cache or a result.

#### Scenario: A point fails
- **WHEN** a point fails and the setting for red runs is off
- **THEN** the run ends green and the commit status is red and names how many points failed

#### Scenario: No Mac is free
- **WHEN** a job of the run has waited 13 minutes for a Mac
- **THEN** the run is cancelled before GitHub ends it as failed, and its parts count as without a result

### Requirement: One Command To Check Again
One command SHALL start the check for a branch, wait for it and print each failed point. It SHALL start a part again, at most twice, when GitHub had no Mac for it.

#### Scenario: Check a branch again
- **WHEN** a person runs the command with a branch name
- **THEN** it prints the outcome of a new run, with the failed points by name and where the pictures and logs are
