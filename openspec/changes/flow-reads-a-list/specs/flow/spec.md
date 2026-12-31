## Purpose

A person's program shares its list of work and questions with signed-in pages through one local file.

## ADDED Requirements

### Requirement: Optional file
The server SHALL read only a configured `flowFile`, expand a leading `~/`, and check for changes at most once every 30 seconds with one read at a time.

#### Scenario: No setting
- **WHEN** the person has set no file
- **THEN** no lookup runs, the snapshot and Health have no Flow data and a signed-in GET of `/api/flow` returns 404

#### Scenario: A replacement
- **WHEN** the file number, size or modification time changes
- **THEN** the next check reads the file even when its date went backwards

### Requirement: Keep usable work
The server SHALL accept JSON objects of at most 20 MB with version 1 and a valid made date. It SHALL keep valid entries, count omissions, name the first omissions, and drop bad optional fields and unknown fields.

#### Scenario: Mixed entries
- **WHEN** a question repeats an ID, a point has an unknown state and another point has a bad link
- **THEN** the repeated question and invalid point count as unread and the other point stays without the link

#### Scenario: A failed read
- **WHEN** the file disappears, access stalls or fails, or the whole file is invalid
- **THEN** Health explains the problem without logging file contents, creating an alert or increasing the badge and the last good list stays available

### Requirement: Share one reading
The server SHALL serve the reading only through authenticated GET `/api/flow` and announce only its revision, made date and empty answer list in the Flow field of live snapshots.

#### Scenario: Only the time changes
- **WHEN** a program writes the same list with a new made date
- **THEN** open pages receive the new date and keep the same revision, which also survives a restart
