## ADDED Requirements

### Requirement: Install from a source archive

The app SHALL install, build and open setup from a source archive without Git metadata, T3 or optional host tools. The README SHALL explain how to unpack it, check prerequisites and run it beyond the life of the terminal.

#### Scenario: First launch on a clean machine

- **WHEN** a user follows the quick start with supported Node.js and pnpm in an empty folder without T3
- **THEN** the server listens on loopback and the browser opens the sample inbox

#### Scenario: Close the terminal

- **WHEN** a user starts the server with the documented background command and closes the shell
- **THEN** the server still answers locally and the user can stop it from a new shell

#### Scenario: Background launch fails

- **WHEN** the server exits before it can listen
- **THEN** the background command fails and points to the log without reporting a running server
