## ADDED Requirements

### Requirement: Find a point in the command palette

The palette SHALL find points for which every word of a nonempty query occurs in the title, number or ID, ignoring case. It SHALL put exact IDs and numbers first, then number and ID prefixes, title prefixes and other matches, keeping list order within each group.

#### Scenario: Words in a different order

- **WHEN** someone types part of an ID and words from the end and the beginning of a title
- **THEN** the matching point appears even if the words came in a different order
- **AND** changes, questions about a whole and points already represented by an open question card stay out of the point results

#### Scenario: Several kinds of match

- **WHEN** the search finds points as well as cards, workstreams and threads
- **THEN** Flow shares the available rows after open cards and workstreams and before threads
- **AND** each row shows up to 160 letters of the title exactly as written, the number when needed, the place and the state in words

#### Scenario: Many results

- **WHEN** other groups need space
- **THEN** Flow uses at most four rows and takes no rows from open cards or workstreams
- **AND** the first exact ID or number match has a row even if the earlier groups filled the palette

### Requirement: Read the list for search

The palette SHALL share one list read per revision with the Flow page and update the results under the current query when the list arrives.

#### Scenario: No list

- **WHEN** someone opens the palette without a configured list
- **THEN** the palette shows no Flow results and loads no Flow code or list

#### Scenario: New list while typing

- **WHEN** a newer revision arrives while the palette is open
- **THEN** the same query finds points in the new revision without another key press
- **AND** the previous results stay visible during the read and a selected point stays selected if it still matches

#### Scenario: A slow or failed read

- **WHEN** the list is still loading or the read failed
- **THEN** the palette says so instead of reporting no matches
- **AND** after 20 seconds a stalled read fails and the next attempt starts a new read

#### Scenario: Long titles

- **WHEN** the list holds 2,500 points with titles of up to 3,000 letters
- **THEN** a built page spends less than 50 milliseconds per typed letter finding and showing matches

### Requirement: Return to a point by its address

Flow SHALL open a selected point by its ID and keep that ID in the address.

#### Scenario: Point still present

- **WHEN** someone chooses a point or follows its address
- **THEN** Flow opens the right tab and part, reveals the row, scrolls to it and opens its card
- **AND** on a phone the card fills the screen

#### Scenario: Point has gone

- **WHEN** the address names a point missing from the current list
- **THEN** Flow says the point has gone and leaves the page usable
