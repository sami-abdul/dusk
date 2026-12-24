## MODIFIED Requirements

### Requirement: One Row Per Person
Comms SHALL group conversations into people with one shared rule. Within one workspace, conversations with the same email address, the same phone number, or the same full name of two words or more SHALL be one person. A first name alone SHALL NOT join two conversations, also when a label follows it, as in "Dana (Northwind)" or "Dana via Support". A number in a name SHALL be a part of it, also when it stands in front, or alone in brackets or behind a dash, so two names that differ only by such a number SHALL be two people. It SHALL NOT count as one of the two words. A phone number, a day, a time, and a number beside words in a label, as in "Dana Reyes (Unit 12)", SHALL NOT count at all. In the title of a call a number SHALL count only when a chat or a draft has a name with it, because it can be the number of the meeting. One address SHALL be one person whatever number stands in the name, because a help desk counts its tickets there. Words that name nobody, such as "the client", and names of several people SHALL NOT count as a name. A group chat or a channel SHALL be a row of its own with the group's name. When the rule does not decide, there SHALL be two rows.

#### Scenario: One person on three channels
- **WHEN** Dana Reyes writes by WhatsApp and by email, and an agent writes a draft for Dana Reyes
- **THEN** Comms has one person with three conversations

#### Scenario: Shared first name
- **WHEN** two conversations are named "Dana" and nothing else ties them together
- **THEN** Comms has two people

#### Scenario: A mailbox several people write from
- **WHEN** two people whose names share nothing write from one address
- **THEN** that address joins nobody, and each person keeps a row

#### Scenario: A teammate answers in a shared inbox
- **WHEN** a teammate of the operator writes in the conversation with Dana Reyes
- **THEN** it stays the conversation of one person, and the teammate's line carries the teammate's name

#### Scenario: Group named after a person
- **WHEN** a group chat is named "Dana Reyes" and Dana Reyes also writes alone
- **THEN** the group and the person are two rows

#### Scenario: Names that differ only by a number
- **WHEN** "Building Site 12" and "Building Site 14" write by WhatsApp, and an agent writes a draft for "Building Site 12"
- **THEN** Comms has two people, and the draft is with "Building Site 12"

#### Scenario: One address with a running number
- **WHEN** a help desk writes from one address as "Ticket 1042" and as "Ticket 1043"
- **THEN** Comms has one row for both

#### Scenario: A first name and a number
- **WHEN** two conversations are named "Dana 2" and nothing else ties them together
- **THEN** Comms has two people

#### Scenario: A phone number in a name
- **WHEN** Dana Reyes writes by WhatsApp as "Dana Reyes 0170 0000001" and by email as "Dana Reyes"
- **THEN** Comms has one person

#### Scenario: The number of a meeting
- **WHEN** the calls "Sprint 12 Review" and "Sprint 13 Review" are filed
- **THEN** Comms has one row for both

#### Scenario: A call named like somebody
- **WHEN** "Building Site 12" and "Building Site 14" write by WhatsApp, and the calls "Building Site 14" and "Building Site 14 #3" are filed
- **THEN** both calls are with "Building Site 14"
- **AND** "Building Site 12" has none

#### Scenario: Somebody known only from a call
- **WHEN** the call "Dana Reyes #3" is all that Comms has of Dana Reyes, and a thread is named "Offer for Dana Reyes"
- **THEN** the panel lists that thread
