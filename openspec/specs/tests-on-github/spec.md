# tests-on-github Specification

## Purpose
How the machines of GitHub test every push and publish one answer for each commit.

## Requirements

### Requirement: Every Push Is Tested On GitHub
While the repository is public, each push to a branch, except one that would only repeat tests, SHALL run the type check, every test, the build, a start of the built app and the look at it in a browser on GitHub's Linux machines, with Node and pnpm versions the README names, and SHALL publish one commit status named `dusk/tests` on exactly the pushed commit. The server's tests SHALL run in three shares on machines of their own, and every test file SHALL be in exactly one of them.

#### Scenario: Everything passes
- **WHEN** a push passes the type check, every test, the build, the start and the look at the app in a browser
- **THEN** its commit has a green `dusk/tests` status within ten minutes of a machine being free

#### Scenario: A test fails
- **WHEN** a test fails twice, the second time with its file running alone
- **THEN** the commit has a red `dusk/tests` status, and the names of the failing tests are in a file a script can read

#### Scenario: The app fails in the browser
- **WHEN** the look at the built app in a browser fails twice
- **THEN** the commit has a red `dusk/tests` status that names the flow that failed, and a picture of the page at that moment is with the run's results

#### Scenario: The app does not start
- **WHEN** `pnpm start` ends by itself, does not answer within a minute or does not end with Ctrl+C
- **THEN** the commit has a red `dusk/tests` status that says which of them it was

#### Scenario: A screen is still loading
- **WHEN** the look at the app comes to a button that is not there yet
- **THEN** it waits for the button up to eight seconds, as a person would, before it counts as missing

#### Scenario: Something loads late above a button
- **WHEN** a part of the page that loads late moves a button while the look aims at it
- **THEN** it presses the button where it stands still, and nothing else

#### Scenario: A test passes on the second try
- **WHEN** a test file fails and then passes when it runs alone
- **THEN** the status is green and the answer names the tests that needed a second try

#### Scenario: A part never answers
- **WHEN** a machine is lost, a time limit is reached or a part writes no result
- **THEN** the status is red and says which part did not finish, and where other shares of a package have answered, which share is missing

#### Scenario: Some test files are slow
- **WHEN** a few test files take far longer than their size says
- **THEN** they are dealt out by the seconds they took on GitHub's machines, and the three slowest are in three different shares

#### Scenario: Only the failed job runs again
- **WHEN** somebody runs only the failed job of a run again, and it passes
- **THEN** the answer keeps the results of the other jobs from earlier attempts, uses only the newest attempt of the re-run job, and turns green
- **AND** when a re-run job writes fewer results, fails before writing any, or is cancelled, older results of that job never make the answer green

#### Scenario: A newer push
- **WHEN** a branch gets another push while its tests run
- **THEN** the older run is cancelled and publishes no pass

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

### Requirement: A Change To The Commands Is Tried Before It Lands
While the repository is public, GitHub's machines SHALL try the install and update commands for each push that changes a file they are made of or read, as `.github/workflows/commands.yml` lists them, except one that would only repeat tests, and for any branch on request, and SHALL publish the commit status `dusk/commands` on exactly the commit they tried. A pull request that changes one of the listed files SHALL land only after the commands have passed with those files as they land.

#### Scenario: Main changed the commands too
- **WHEN** a pull request changes a listed file, and a merge with main brings another change to one
- **THEN** the commands are tried again before it lands: on the merge commit, or, when that push was left out, on the commit that the merge line makes of the two

#### Scenario: Main brings nothing for the commands
- **WHEN** the last run of such a pull request passed, and a merge with main changes no listed file
- **THEN** that pass counts, and nobody waits for another one

#### Scenario: No pass yet, and the merge starts no run
- **WHEN** the last run of such a pull request failed, was stopped or never started, and a merge with main changes no listed file
- **THEN** a run is asked for, and its answer is on the merge commit

#### Scenario: A pull request about something else
- **WHEN** a pull request changes no listed file
- **THEN** nobody waits for a `dusk/commands` status

### Requirement: No Mail While Work Is Under Way
A run SHALL end as successful when a test, the type check or the build fails, so GitHub sends the owner no mail about a failed run, until the repository variable `FAILED_TESTS_FAIL_THE_RUN` is `true`.

#### Scenario: A broken test, setting off
- **WHEN** a test fails and `FAILED_TESTS_FAIL_THE_RUN` is not `true`
- **THEN** the commit status is red and the run ends as successful

#### Scenario: A broken test, setting on
- **WHEN** a test fails and `FAILED_TESTS_FAIL_THE_RUN` is `true`
- **THEN** the commit status is red and the run ends as failed

### Requirement: Nothing To Gain For Others
The workflows SHALL use no secrets and no event that runs a fork's code with this repository's rights. Jobs that run the repository's code SHALL have a read-only token. Actions SHALL be GitHub's own, pinned to a full commit hash, and every job SHALL have a time limit.

#### Scenario: A pull request from a fork
- **WHEN** someone opens a pull request from a fork
- **THEN** no workflow of this repository starts for it

#### Scenario: The repository is private
- **WHEN** the repository is private
- **THEN** no job starts

#### Scenario: Public logs
- **WHEN** anyone reads a run's log
- **THEN** it holds test names, counts and short error messages, no environment variables, and nothing the program under test printed except a few lines of a start that failed

### Requirement: A Script Leaves Nothing Behind
A script that opens a browser or a made-up inbox SHALL take the browser, every process it started and their temp folders with it, whether it ends by itself, breaks, is interrupted or is killed, and SHALL touch no process and no folder that it did not make.

#### Scenario: Someone kills the script
- **WHEN** a script with an open browser is killed, alone or with its process group and every process below it
- **THEN** its browser, the browser's helpers and all their temp folders are gone a moment later

#### Scenario: Two scripts at once
- **WHEN** one of two scripts with a browser is killed
- **THEN** the other script's browser and folders stay

### Requirement: The Versions The README Names Are Checked Every Day
Once a day and on demand, GitHub's machines SHALL install, build, test and start the program with the oldest and the newest Node the README allows and with pnpm 10, 11 and 12, and SHALL do the same from a `git archive` unpacked into a folder with a space in its name.

#### Scenario: A version breaks
- **WHEN** one of these fails
- **THEN** the status `dusk/versions` on the newest commit of `main` is red and names the version and the step

### Requirement: No Cache Between Runs
No workflow of this repository SHALL keep a cache or take anything out of one. A job without rights can write into a cache, and whatever takes it out later would run it as its own.

#### Scenario: Other people's code leaves something behind
- **WHEN** a job that runs other people's code writes a cache under a name of ours
- **THEN** no run of the tests, and no other run, ever takes it
