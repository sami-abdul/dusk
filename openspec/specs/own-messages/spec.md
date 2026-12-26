# own-messages Specification

## Purpose
How Dusk knows which messages in Comms are the person's own, and how they say it themselves.

## Requirements

### Requirement: The Person's Own Messages Are Known as Theirs
Comms SHALL show every message that the person sent on the right, whatever way it went, and the list SHALL say "You:" before it. A message of theirs SHALL never make a conversation wait for them.

A message is the person's own when the tool says so, when it came from an address of an account they are signed in with, or when it is signed with a full name of theirs. Their names are those in the settings and those of the accounts they are signed in with. A full name SHALL also fit a longer one that begins with it, unless that one only adds a number. It SHALL fit nobody where two people in that conversation could be the person, and one word alone SHALL never fit a longer name. On a mail outside a shared inbox a longer name SHALL say nothing, because such a mail comes by itself: nobody knows who else could be the person, and it has an address. The comments and the mails of a shared inbox are looked at separately, because a tool can take their names from two places. A mail that the person sent SHALL stand in the conversation with the one it went to.

Where the settings hold an address of the person, that address SHALL decide about mail, and a name alone SHALL not. What a machine sends in the person's name SHALL not count as theirs. A message for somebody else in a group SHALL count as one to the person as well when it holds a name of theirs, and SHALL not because of a word that only stands beside such a name, as "Design" does in "Robin Hale (Design)". Where Dusk reads a tool through the person's own sign-in, or their WhatsApp on this Mac, the tool says itself what they sent. Somebody else who has their name there SHALL stay somebody else.

#### Scenario: A tool adds a family name
- **WHEN** the settings say "Robin Hale" and a teammate's inbox shows comments by "Robin Hale Moreno"
- **THEN** these comments stand on the right, and a question in them waits for nobody here

#### Scenario: Two could be the person
- **WHEN** "Robin Hale Moreno" and "Robin Hale Lopez" both write in one conversation and the settings say "Robin Hale"
- **THEN** both stay on the left

#### Scenario: A new computer
- **WHEN** the settings hold no name and the person connects an account that is in the name of Robin Hale
- **THEN** messages by Robin Hale stand on the right in every conversation, also in those that were stored before
- **AND** they no longer do once that account is disconnected

#### Scenario: Somebody of the same name
- **WHEN** Slack is connected and another member of that workspace, who has the same name as the person, asks them something
- **THEN** that message stands on the left and waits for them

#### Scenario: An answer by mail
- **WHEN** Dana Reyes asks something by mail and the person answers from the address of an account they connected
- **THEN** both mails are one conversation with Dana Reyes, and it no longer waits

#### Scenario: A longer name on a mail
- **WHEN** the settings say "Robin Hale" and a mail by "Robin Hale Moreno" came from an address that Dusk does not know
- **THEN** that mail stands on the left, and a press on the name offers "This is me"

#### Scenario: Another address
- **WHEN** the settings hold the address robin@studio.example and a mail by "Robin Hale" came from another address
- **THEN** that mail stands on the left

#### Scenario: The person's own name has a number
- **WHEN** the person is called "Building Site 12" in the settings, and "Building Site 14" writes in the same group
- **THEN** only the messages of "Building Site 12" stand on the right, also among those that were stored before
- **AND** a message that asks somebody else to send 12 of them is not for the person

### Requirement: The Person Can Say Whose a Name Is
A press on the name of a message in Comms SHALL offer "This is me". On a message that Dusk took for the person's own because of its name, that name SHALL show, and a press on it SHALL offer "This is not me". What the person says SHALL count in every conversation, for that name alone, before everything that Dusk works out from names. A message from an address of theirs SHALL stay theirs, also when they said that somebody else has the name on it. Their word on a nickname SHALL take no message from another name of theirs. A word that a tool puts where it does not know who wrote, such as "Teammate" or "Group member", SHALL offer neither. The confirmation SHALL offer Undo, which brings back what counted before.

Where a conversation shows no names, because one person writes there and nobody answered, the panel about that person SHALL offer "This is me".

#### Scenario: A nickname
- **WHEN** the person presses "Rob H." in a group and then "This is me"
- **THEN** all messages by "Rob H." stand on the right, also in other conversations
- **AND** conversations that only waited because of them no longer wait

#### Scenario: Undo
- **WHEN** they press Undo after that
- **THEN** every message is back on the side where it was

#### Scenario: A relative of the same name
- **WHEN** Dusk took "Robin Hale Moreno" for the person and they press "This is not me"
- **THEN** these messages stand on the left, and a question in them waits for the person again
- **AND** a mail among them stands in the conversation with whoever wrote it again, after the next sync

### Requirement: Stored Conversations Follow
When it becomes known better who the person is, Dusk SHALL mark all stored conversations again and judge anew whose turn it is. A conversation that the person archived, or that was settled, SHALL stay so until somebody else writes in it. The next read of the same messages SHALL count as nothing new, also when it knows better than the stored ones who wrote them.

#### Scenario: After the update
- **WHEN** Dusk starts with this rule for the first time and a stored conversation waits because of the person's own question
- **THEN** it no longer waits, without a new message

#### Scenario: Dealt with in the tool itself
- **WHEN** a message in a connected account was dealt with there, and the person presses "This is me" on its sender and then Undo
- **THEN** it waits for nobody, before and after

#### Scenario: Put away before
- **WHEN** a conversation that the person archived holds messages that change sides
- **THEN** it stays archived, also after the next sync

#### Scenario: A press during a sync
- **WHEN** the person presses "This is me" while a sync runs that has read the files already
- **THEN** their word counts for what this sync stores
