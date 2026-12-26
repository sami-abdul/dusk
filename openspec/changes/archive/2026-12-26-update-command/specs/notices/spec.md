## ADDED Requirements

### Requirement: Licences Of What Dusk Ships
`NOTICES.md` SHALL name every piece of artwork and code by others that the repository holds, with its source, its licence and the text that licence asks to be kept. A test SHALL fail when a font, sound, picture or copied component is in the repository and not in the file.

#### Scenario: A new copied component
- **WHEN** a copied component, font, sound or picture is added without an entry
- **THEN** the test names it

### Requirement: About In Settings
Settings SHALL have an "About" part that shows which version runs, its date, how to update it, and the notices, readable without the internet.

#### Scenario: Reading the notices
- **WHEN** a person opens Settings and About
- **THEN** the version and the notices are shown, with keyboard and screen reader access
