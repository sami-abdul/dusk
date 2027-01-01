## ADDED Requirements

### Requirement: Each version reads a Flow list

The version checks SHALL run the Flow tests from source and verify that the built program reads a sample list on each version.

#### Scenario: The server starts but the reader fails
- **WHEN** the built program serves the page but fails to return the sample list
- **THEN** the start check fails for that version
