## ADDED Requirements

### Requirement: What The Plan Read Counts Too
When a plan has read the newest message of an agent in a thread of the person's own, and found there that the agent needs them, its workstream SHALL say so by the time that the plan read, also while no card shows it. An ask that a card shows SHALL count once, as the card has it. It SHALL end when the person writes in that thread, and when a newer message of the agent has been read. Without a plan nothing SHALL be guessed in its place.

#### Scenario: No card shows it
- **WHEN** a plan reads that an agent goes on once the person has sent the price list on Friday, and no card asks for that
- **THEN** the workstream says that it needs the person on Friday, for the price list

#### Scenario: A card shows it
- **WHEN** a card of that thread asks for the price list by Friday
- **THEN** the workstream names it once, and a press leads to that card

#### Scenario: The person writes there
- **WHEN** the person writes in that thread
- **THEN** the workstream no longer needs them for it
