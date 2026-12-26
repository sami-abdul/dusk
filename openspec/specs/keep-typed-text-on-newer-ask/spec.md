# keep-typed-text-on-newer-ask Specification

## Purpose
What happens to the text a person has typed when the agent asks something newer on the same card.

## Requirements

### Requirement: Typed Text Survives A Newer Ask
When a newer ask arrives on an Inbox card, the composer SHALL keep its text, and SHALL clear answers, files, lane and the unconfirmed reply. Kept text SHALL NOT be sent unless the person sends it.

#### Scenario: Typed with no question involved
- **WHEN** the person has typed text on a card and a newer ask arrives
- **THEN** the text stays in the composer and the answers are cleared

#### Scenario: Ask changed while the card was closed
- **WHEN** a card's ask changes while another card is open or during a reload
- **THEN** the text typed on it is in the composer when it opens again

#### Scenario: Unconfirmed reply dropped while closed
- **WHEN** a reply was not confirmed and its ask changes while the card is closed
- **THEN** its text is in the empty composer when the card opens again, with the stronger line, and nothing is sent or read

### Requirement: The Composer Says The Ask Changed
While the composer holds text kept across an ask, it SHALL show "The ask changed. Check your text before you send it.", or for an unconfirmed reply "The ask changed, and your last reply may already have reached the agent. Check the thread before you send it." The line SHALL go when the person edits, sends or clears the text.

#### Scenario: The person edits the text
- **WHEN** the line is shown and the person changes the text
- **THEN** the line goes and the text stays
