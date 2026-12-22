# archive-updates Specification

## Purpose
How an install made from a source archive is updated in place on macOS and Linux, keeping the previous copy so it can be restored.

## Requirements

### Requirement: Update an archive installation

The README SHALL explain how to update Dusk on macOS and Linux while retaining the old installation for recovery.

#### Scenario: Update a service or terminal installation
- **WHEN** a reader replaces an earlier archive
- **THEN** the instructions cover stopping Dusk, unpacking into a new folder, copying data, retaining external settings, installing dependencies, rebuilding and restarting in the same mode
- **AND** the reader can check the app and decide when to remove the old folder or restore it
