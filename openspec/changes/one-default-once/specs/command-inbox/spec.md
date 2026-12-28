## MODIFIED Requirements

### Requirement: The List Below The Line Is Read
When nothing stands behind `Needs operator:`, or a text that ends with a colon and has a list below, the lines below SHALL be its points, numbered, with bullets or as plain lines. `Default:` SHALL be read the same way. A default SHALL belong to the point with its number, else to the one in its place, and a single default SHALL count for every point, until a plan has read which of them it is for. A card SHALL show such a default once.

#### Scenario: Two numbered lists
- **WHEN** an agent writes `Needs operator:` with two numbered lines below it and `Default:` with two numbered lines below that
- **THEN** the card has two points, each with its own default

#### Scenario: Text below the list
- **WHEN** an agent writes its questions and their defaults, and then a paragraph that explains more
- **THEN** the paragraph is no question of its own

#### Scenario: A day as the default
- **WHEN** the default says `24. December`
- **THEN** the card says that day

#### Scenario: One default for all
- **WHEN** two points stand below the line and one default follows
- **THEN** both points have that default, and the card shows it once

#### Scenario: The update
- **WHEN** a card for such a message was answered before the version that reads the list
- **THEN** it stays closed, and an open one gets its points without a second card

#### Scenario: A question that an earlier version left out
- **WHEN** an earlier version showed only the first of two questions of a message, and its card closed
- **THEN** the second one is asked after the update, unless the person dismissed the card
