# comms-screen Specification

## Purpose
What the Comms screen shows on every size of screen: the people, their conversations, the reply box and the part about each person.

## Requirements

### Requirement: Comms Names Only Tools That Can Be Connected
While no account that brings messages is connected, Comms SHALL name the tools that can be connected on the computer Dusk runs on, and no others. It SHALL take them, and whether one is connected, from the list that setup and Settings show. When a Mac does not say how WhatsApp stands, Comms SHALL claim neither. When Dusk cannot read an account that was connected, Comms SHALL name it, say that its messages do not show up, name the accounts that work, and lead to what to do. It SHALL look again by itself until it can.

#### Scenario: A Linux computer without a Microsoft app
- **WHEN** nobody wrote yet, no account is connected, and Dusk runs on Linux without a Microsoft app
- **THEN** Comms says "Connect Slack or Missive, and their messages show up here. Nothing is sent without you."

#### Scenario: A Mac
- **WHEN** the same Dusk runs on a Mac
- **THEN** the sentence names WhatsApp too

#### Scenario: WhatsApp is not finished
- **WHEN** a person pressed Connect for WhatsApp and left before macOS gave the permission
- **THEN** Comms still offers to connect an account, and does not say that one is connected

#### Scenario: The sign-in to Slack ran out
- **WHEN** nobody wrote yet and Slack was connected until its sign-in ran out
- **THEN** Comms says "Dusk cannot read Slack right now, so its messages do not show up here."
- **AND** its button "See what to do" opens the list of tools

#### Scenario: macOS lets Dusk in again
- **WHEN** Comms says that Dusk cannot read WhatsApp, and the person allows it on the Mac
- **THEN** the sentence goes within a few seconds, without a reload

#### Scenario: One account works and another does not
- **WHEN** Missive is connected and the last read of Slack failed
- **THEN** Comms says that Dusk cannot read Slack right now and that Missive is connected

#### Scenario: The last check of Slack failed
- **WHEN** Slack is connected and its last check ran into a timeout
- **THEN** Comms says that the account is connected, not that one is missing
