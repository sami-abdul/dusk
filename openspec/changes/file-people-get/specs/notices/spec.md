## MODIFIED Requirements

### Requirement: Licences Of What Dusk Ships
`NOTICES.md` SHALL name every piece of artwork and code by others in the file that people get, with its source, its licence and the text that licence asks to be kept. What only the repository holds SHALL have its notice next to it. A test SHALL fail when a font, sound, picture or copied component is in the repository and not in `NOTICES.md`.

#### Scenario: A new copied component
- **WHEN** a copied component, font, sound or picture is added without an entry
- **THEN** the test names it
