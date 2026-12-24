## ADDED Requirements

### Requirement: Changes Are Real And Have Names
The install command, the update command and About SHALL say that a version has changes only when a file that came with it is gone or does not hold what it came with, and SHALL name the first three such files and count the others. These SHALL be the files that an update would stop at. A file that was only saved again, moved or copied with the same contents SHALL NOT count, and neither SHALL one that a person added. When the original cannot be fetched, and for a build by hand, which fetches nothing, the time of the files SHALL decide. Where nothing can tell, the commands SHALL say nothing of changes. What is installed SHALL be what the command looked at before it asked.

#### Scenario: Nobody touched it
- **WHEN** a person installs or updates from an archive that nobody changed
- **THEN** neither the command nor About speaks of changes, and the version has its plain name

#### Scenario: A changed file
- **WHEN** a person edits a file that came with the archive and installs that copy
- **THEN** the command and About name that file

#### Scenario: Put back as it came
- **WHEN** a person puts a changed file back as it came, edits another one and installs again
- **THEN** the command and About name only the other one

#### Scenario: Gone from a checkout
- **WHEN** a file that git follows is gone from a checkout, and a person installs it
- **THEN** the command and About name that file, and the next update brings it back, also with the same version

#### Scenario: Saved while the command asks
- **WHEN** a person saves a file after the command has looked at it
- **THEN** the command stops before it builds anything, and says to run it again

#### Scenario: A copy that lost the times of its files
- **WHEN** a person copies the folder in a way that gives every file a new time, edits one of them and installs that copy
- **THEN** the command fetches the original, and names only that file

#### Scenario: Only saved again
- **WHEN** a file has another time and the same contents
- **THEN** it does not count as changed

### Requirement: The Update Says What Is New
Before it asks, `update.sh` SHALL say what changed since the version in place, in at most four lines, the newest first, for a git checkout and for an unpacked archive. The words SHALL be the titles of the changes, without their numbers. When there are more, it SHALL give the address where all of them are listed. When nobody answers there, it SHALL give that address alone and go on.

#### Scenario: A copy from an archive
- **WHEN** a person updates a copy that was unpacked from an archive, and six changes came since
- **THEN** the command shows the four newest and the address of the whole list

#### Scenario: GitHub does not answer
- **WHEN** the list cannot be fetched
- **THEN** the command gives its address, and the update goes on
