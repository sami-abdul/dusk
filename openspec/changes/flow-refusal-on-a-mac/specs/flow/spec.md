## ADDED Requirements

### Requirement: Explain a refusal to read the list

Flow SHALL report a macOS folder refusal only for `EPERM` on macOS.

#### Scenario: macOS refuses folder access

- **WHEN** opening the list on macOS fails with `EPERM`
- **THEN** Health says macOS did not let the app read the folder

#### Scenario: The file lacks read permission

- **WHEN** opening the list fails with `EACCES` on any system or `EPERM` on another system
- **THEN** Health says Flow does not have permission to read the file
