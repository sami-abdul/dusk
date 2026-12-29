## ADDED Requirements

### Requirement: No Cache Between Runs
No workflow of this repository SHALL keep a cache or take anything out of one. A job without rights can write into a cache, and whatever takes it out later would run it as its own.

#### Scenario: Other people's code leaves something behind
- **WHEN** a job that runs other people's code writes a cache under a name of ours
- **THEN** no run of the tests, and no other run, ever takes it

## MODIFIED Requirements

### Requirement: A Push That Would Repeat Tests Runs Nothing
A push to `main` that holds exactly the files with which a commit has passed, in one of the last hundred runs, SHALL take its green status from that commit, name it, and run nothing. While the repository variable `MERGE_LINE` is `true`, a push whose newest commit only merges `main` into a commit that has passed SHALL get a green status that begins with `Not run`, and run nothing. Nothing SHALL land on such a status. Every other push, every push of the merge line, every run that somebody asks for or starts again, and every push that cannot be judged SHALL run in full. The same SHALL hold for `dusk/commands`.

#### Scenario: What was tested lands
- **WHEN** `main` gets the files with which a commit has passed
- **THEN** its status is green at once and says `The same files as the tested` and the short name of that commit

#### Scenario: It brings other packages
- **WHEN** such a push to `main` brings another lock file
- **THEN** it is left out all the same, because every run fetches its own packages

#### Scenario: Main comes into a branch that has passed
- **WHEN** somebody merges `main` into a branch that has passed, and git needs no help with it
- **THEN** the status is green, begins with `Not run`, and whoever waits for the answer goes on

#### Scenario: Somebody solved the merge
- **WHEN** the merge holds other files than git makes of its two parents alone
- **THEN** everything runs

#### Scenario: Main comes into a branch that has not passed
- **WHEN** the branch had failed, was still being tested or never tested when `main` came in
- **THEN** everything runs

#### Scenario: The same commit comes again
- **WHEN** such a merge is pushed again, and has an answer from its own tests
- **THEN** a pass stays as it is and nothing runs, and after a failure everything runs

#### Scenario: Somebody wants it tested all the same
- **WHEN** a run that was left out is started again
- **THEN** everything runs, and that answer counts
