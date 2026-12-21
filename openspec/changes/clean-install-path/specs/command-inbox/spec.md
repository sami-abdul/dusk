## ADDED Requirements

### Requirement: Install from a source archive

The app SHALL install, build and open setup from a source archive without Git metadata, T3 or optional host tools. The README SHALL explain how to unpack it, check prerequisites and recognise the first screen.

#### Scenario: First launch on a clean machine

- **WHEN** a user follows the quick start with supported Node.js and pnpm in an empty folder without T3
- **THEN** the server listens on loopback and the browser opens the sample inbox
