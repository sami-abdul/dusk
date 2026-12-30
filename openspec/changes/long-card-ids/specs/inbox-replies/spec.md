## ADDED Requirements

### Requirement: Closed cards accept the same IDs as card links

The server SHALL accept a card ID up to the card path limit of 1,400 characters when the page asks how the card ended. The page SHALL group IDs by their size in the address and send at most 100 at a time.

#### Scenario: One long form ID beside a short ID

- **WHEN** the page asks about a T3 form with a 430-character card ID alongside a short card ID
- **THEN** the server answers for both with the same rules for hidden and missing cards as for any other ID

#### Scenario: A hundred long IDs on one page

- **WHEN** a page has drafts for 100 cards with 430-character IDs that closed at their source
- **THEN** the page asks about each once in requests that fit the server's address limit and lists none of those drafts under "Not sent"
- **AND** the saved text stays available on each closed card
