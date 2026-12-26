# archive-updates Specification

## Purpose
How an install made from a source archive is updated in place on macOS and Linux, keeping the previous copy so it can be restored.

## Requirements

### Requirement: Update an archive installation

An unpacked archive SHALL be updated by `scripts/update.sh`, described in the README, and the documentation SHALL say how to bring a copy from before that command up to date and how to go back.

#### Scenario: Update a service or terminal installation
- **WHEN** a reader replaces an earlier archive
- **THEN** one command updates it, in the way it runs, and keeps the previous version and a copy of the data
- **AND** the reader can check the app and go back with one command

#### Scenario: A copy without the command
- **WHEN** a reader has an archive from before `scripts/update.sh`
- **THEN** the documentation gives the commands that bring it up to date without losing its inbox
