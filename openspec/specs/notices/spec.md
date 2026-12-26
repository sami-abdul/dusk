# notices Specification

## Purpose
Which work by others is in Dusk and under which licences, and where a person reads that and the version that runs.

## Requirements

### Requirement: Licences Of What Dusk Ships
`NOTICES.md` SHALL name every piece of artwork and code by others in the file that people get, with its source, its licence and the text that licence asks to be kept. What only the repository holds SHALL have its notice next to it. A test SHALL fail when a font, sound, picture or copied component is in the repository and not in `NOTICES.md`.

#### Scenario: A new copied component
- **WHEN** a copied component, font, sound or picture is added without an entry
- **THEN** the test names it

### Requirement: About In Settings
Settings SHALL have an "About" part that shows which version runs, its date, how to update it, and the notices, readable without the internet.

#### Scenario: Reading the notices
- **WHEN** a person opens Settings and About
- **THEN** the version and the notices are shown, with keyboard and screen reader access

### Requirement: The Licence Of Dusk Itself
`LICENSE` SHALL hold the text of the MIT License, word for word, under a copyright line that names no person. Every package of this project SHALL name that licence. The README and the first lines of `NOTICES.md` SHALL say that it covers what was made for this project, and that the work of others keeps its own licences. Tests SHALL fail when the file, its words or the name in a package is missing, and when the file that people get does not hold it.

#### Scenario: A person wants to use the code
- **WHEN** a person looks at the repository, or at the folder they unpacked to install Dusk
- **THEN** `LICENSE` and `NOTICES.md` are at the top, and the README leads to both

#### Scenario: A person reads the notices in Settings
- **WHEN** they open About
- **THEN** the words above the list say which licence covers the rest of Dusk

#### Scenario: A new package without a licence
- **WHEN** a change adds a `package.json` that names no licence
- **THEN** a test names it
