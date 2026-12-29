# real-mac-check Specification

## Purpose
What is checked on a real, clean Mac, and how that check is started and its result read.

## Requirements

### Requirement: Setup Is Checked On A Real Mac
The repository SHALL carry a check that runs on a clean Mac and does what a person does there: run the README's blocks as they are written, open Dusk in Chrome and in Safari's engine, and go through setup. It SHALL read the blocks from the README itself, so a README that no longer works fails the check.

#### Scenario: The README works
- **WHEN** the check runs on a clean Mac
- **THEN** the README's commands for installing, starting over, moving and removing run in zsh in the order written, Dusk answers on its address, and setup opens in both browsers

#### Scenario: The README is wrong
- **WHEN** one of those commands fails, or a section the check follows is gone
- **THEN** the check names that command or section as failed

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

### Requirement: Quiet, Safe And Public Runs
A run SHALL end green and publish its outcome as the commit status `dusk/mac`, unless the repository's setting asks for red runs. It SHALL use no secret and no account, SHALL give a fork nothing, SHALL use only GitHub's own actions pinned to a commit, and SHALL NOT run in a private repository. It SHALL NOT store T3's program in the repository, a cache or a result. A run that a change on `main` starts SHALL leave two of the account's five Macs free, and SHALL have a status of its own.

#### Scenario: A point fails
- **WHEN** a point fails and the setting for red runs is off
- **THEN** the run ends green and the commit status is red and names how many points failed

#### Scenario: A site does not answer
- **WHEN** the Mac finds no site for a while as a point installs a program from its maker
- **THEN** it is tried again a few times and the log shows each try, and when no try succeeds the point fails and names the site

#### Scenario: No Mac is free
- **WHEN** a job of the run has waited 13 minutes for a Mac
- **THEN** the run is cancelled before GitHub ends it as failed, and its parts count as without a result

#### Scenario: A run is stopped
- **WHEN** a run is cancelled and no point has failed until then
- **THEN** the commit status stays open and says that the check was stopped, how many points were ok, and how many parts have no answer
- **AND** a part that only used up its own time counts as failed

### Requirement: One Command To Check Again
One command SHALL start the check for a branch, wait for it and print each failed point. It SHALL start a part again, at most twice, when GitHub had no Mac for it.

#### Scenario: Check a branch again
- **WHEN** a person runs the command with a branch name
- **THEN** it prints the outcome of a new run, with the failed points by name and where the pictures and logs are

### Requirement: A Newcomer's Whole Path
With T3 for Mac open, the check SHALL install Dusk from an archive in a folder without git, set it up, update it, go back, move it, start over, remove it and install it again, each with the command the README gives. It SHALL do the same update from a git checkout and from an archive that are older than the update command. After each step it SHALL compare the pairing, the cards, the settings and an answer that was sent with those before.

#### Scenario: A new version does not start
- **WHEN** the check updates to an archive whose server ends at once
- **THEN** the point passes only when Dusk went back by itself, and the pairing, the cards and the settings are as before

#### Scenario: The README names another command
- **WHEN** the README changes the command for one of these steps
- **THEN** the check runs the new one, and names the step as failed when the README has no command for it

#### Scenario: Safari has unpacked the file
- **WHEN** a person loads the file with Safari, which leaves `dusk.tar` of `dusk.tar.gz` in Downloads
- **THEN** the README's lines for installing and for updating from a file work as they are written

### Requirement: Two Machines
With T3 for Mac linked to a second T3, the check SHALL connect that second machine, read its threads, answer one of them, and restart each of the programs. It SHALL hold every program of the Mac still for three minutes while the second machine goes on.

#### Scenario: An old copy, and a machine it never connected
- **WHEN** a git checkout from before the update command is updated as the guide says, and its T3 links to a second machine
- **THEN** Settings, Connections shows that machine with a Connect button, and one press brings its threads and cards

#### Scenario: The Mac sleeps
- **WHEN** an agent on the second machine asks for something while every program of the Mac stands still
- **THEN** both machines are back within a minute of waking, the ask is on the page that was open, and no other card came with waking

### Requirement: Real Programs, Made-Up Accounts
The check SHALL use the programs a person has: T3 for Mac, WhatsApp, Tailscale, the GitHub CLI, Claude Code and Codex, each from its maker. It SHALL sign in to none of them. Where an account is needed it SHALL use a made-up entry, and a stand-in on the same Mac that records what was asked and with which sign-in. A code to scan SHALL be covered in every picture.

#### Scenario: Tidying with a normal Claude Code sign-in
- **WHEN** Claude Code's entry in the Keychain is made up and a question in WhatsApp was answered by somebody else
- **THEN** the check shows which sign-in the stand-in got, what it got to read, and that Dusk cleared the question

#### Scenario: WhatsApp shows its code
- **WHEN** WhatsApp for Mac reaches the code to scan
- **THEN** the point passes, and the picture shows a grey field in its place

### Requirement: What A Mac At GitHub Cannot Show Is Written Down
The guide of the check SHALL list what only a person with a Mac can try, and why.

#### Scenario: A permission that is never asked for
- **WHEN** GitHub's Macs guard no app's files, because they run without System Integrity Protection
- **THEN** the guide names the permission for WhatsApp's file as one for a person, and no point claims to have shown it
