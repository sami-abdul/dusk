## ADDED Requirements

### Requirement: Comms Names Only Tools That Can Be Connected
While no account that brings messages is connected, Comms SHALL name the tools that can be connected on the computer Dusk runs on, and no others. It SHALL take them, and whether one is connected, from the list that setup and Settings show.

#### Scenario: A Linux computer without a Microsoft app
- **WHEN** nobody wrote yet, no account is connected, and Dusk runs on Linux without a Microsoft app
- **THEN** Comms says "Connect Slack or Missive, and their messages show up here. Nothing is sent without you."

#### Scenario: A Mac
- **WHEN** the same Dusk runs on a Mac
- **THEN** the sentence names WhatsApp too

#### Scenario: The last check of Slack failed
- **WHEN** Slack is connected and its last check ran into a timeout
- **THEN** Comms says that the account is connected, not that one is missing
