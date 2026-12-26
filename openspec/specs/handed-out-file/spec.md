# handed-out-file Specification

## Purpose
What the file that people get holds, and how a copy made from it knows which of its files a person changed.

## Requirements

### Requirement: The File Holds What A Person Needs
An archive of any commit, as GitHub hands it out and as `git archive` makes it, SHALL hold what a person needs to install, use, change and test Dusk, with the specs, the pages, `CLAUDE.md` and the tests of the program among it. It SHALL NOT hold the plans of single changes, instructions for a planning tool, or what only runs the checks of this repository.

#### Scenario: Install and test from the file
- **WHEN** the file is unpacked into an empty folder
- **THEN** `pnpm install`, `pnpm build`, `pnpm typecheck` and `pnpm test` pass there

#### Scenario: Look around in it
- **WHEN** a person or an agent lists the folder
- **THEN** `openspec` holds the specs and no changes, and there are no workflows and no scripts that only GitHub's machines run

### Requirement: Nothing In The File Leads Out Of It
No text in the file SHALL name a path or a command of this repository that the file does not hold.

#### Scenario: A page names a part that is left out
- **WHEN** a change adds the path of a part that is left out to a file that people get
- **THEN** a test fails and names the file and the path

### Requirement: A Copy Knows Its Own Files
A copy made from an archive SHALL say which version it is. It SHALL tell the files that are as they came from the ones a person changed, also when the change is older than the install, and also without a network as long as its files have the times they were unpacked with. When nothing says whether a file was changed, it SHALL compare the files with the original of that version before it replaces or deletes any, and SHALL NOT say that the person changed something.

#### Scenario: Nothing was changed
- **WHEN** a person unpacks the file, installs it and updates it twice
- **THEN** no command names a changed file, and About shows the version alone

#### Scenario: A file was edited before the install
- **WHEN** a person edits a file of the unpacked folder, installs it and updates it later
- **THEN** the install says that the version has changes of the person's own, and the update names that file and stops

#### Scenario: A file was deleted before the install
- **WHEN** a person deletes a file of the unpacked folder, installs it and updates it later
- **THEN** the update brings the file back, and no command says that something was changed

#### Scenario: A folder that was copied without the times of its files
- **WHEN** a person copies the unpacked folder with a tool that sets new times, and installs the copy
- **THEN** the install says the version alone, and an update names exactly the files that differ from the original

### Requirement: A Copy In A Repository Of The Person's Own
An unpacked copy SHALL be installed, updated and removed as one, also when the person keeps the folder in a git repository of their own. No command SHALL delete that repository.

#### Scenario: Git is set up in the unpacked folder
- **WHEN** a person runs `git init` and commits in the unpacked folder, and then installs and updates it
- **THEN** both work, and their commits are as they were

#### Scenario: Remove such a copy
- **WHEN** they run `remove.sh`
- **THEN** the files that came with Dusk are gone, and `.git` is still there and named

### Requirement: A Build Makes Only What Runs
A build SHALL leave the tests out, so that an install spends no time, memory or room on them.

#### Scenario: Install on a small computer
- **WHEN** a person installs or updates Dusk
- **THEN** the folders that the build makes hold no tests, and `pnpm typecheck` still checks them
