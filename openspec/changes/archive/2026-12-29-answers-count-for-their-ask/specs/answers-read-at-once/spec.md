## ADDED Requirements

### Requirement: An Ask With a Draft Among Its Items
An ask that has a message to somebody among several items SHALL be answered like any other ask, on every computer: a line with the number of an item settles that item alone, with or without a plan, and any other words are read by a plan where one can. An ask that has nothing but a draft SHALL keep the button that says it went out, and a plan SHALL read what the person writes to it only when the words move it to another day.

#### Scenario: One of two
- **GIVEN** an ask with "1. Send the email to the client" and "2. Pick a colour" on two computers
- **WHEN** the person answers the first item on one of them
- **THEN** the second item stays open on both

#### Scenario: A draft that waits for its day
- **WHEN** the person writes "Move to Tuesday next week" to an ask that has nothing but a draft
- **THEN** it stays open under that day, also when the agent says that it is done

### Requirement: A Note About a Draft Is for Its Ask
The note that a draft went out SHALL name in its ID the ask with that draft when nothing else on its card waits for the person. The wish for another text SHALL name it only when the ask has nothing but that draft. Otherwise a note SHALL say that it is for no ask that is known. On every computer, also the one whose own T3 holds the thread, the note that a draft went out SHALL close the ask that it names, with or without a plan, and no note SHALL close one that it does not name. A note that was sent before an update, without an answer from T3, SHALL go out under the same ID after it.

#### Scenario: A newer question
- **GIVEN** a draft on a card, and a question that the agent asked after it
- **WHEN** the person says on one computer that the draft went out
- **THEN** the draft leaves the other computer too, and the question stays open there

#### Scenario: A draft beside a question
- **GIVEN** an ask with a draft and a question
- **WHEN** the person says in Comms on one computer that the draft went out
- **THEN** the question stays open on the other computer

#### Scenario: The draft was the last to be dealt with
- **GIVEN** an ask with a draft and a question, and the question is answered
- **WHEN** the person says in Comms on one computer that the draft went out
- **THEN** the card closes on both computers

#### Scenario: Two drafts for one item
- **GIVEN** an ask "Send both" with two drafts
- **WHEN** the person says that the first one went out
- **THEN** the card stays on both computers until the second one went out too

#### Scenario: A question about one more draft
- **GIVEN** an ask with "1. Send both drafts" and "2. Shall I draft one for Kim too?"
- **WHEN** the person says that both drafts went out
- **THEN** the second item stays open on both computers

#### Scenario: The next draft has the same row
- **GIVEN** an ask "Send it" with a draft for one person, and a later ask "Send it" with a draft for another person
- **WHEN** the person says that the first draft went out
- **THEN** the later ask stays open on every computer

### Requirement: An Answer for the Ask Before
An answer whose ID names an ask SHALL close no other ask that the agent finished after it was sent, also when no plan can read it.

#### Scenario: A yes while the agent writes
- **GIVEN** a question, and an agent that is at work and asks another one at the end of its run
- **WHEN** the person sends "Yes" from the card of the first question before the agent is done
- **THEN** the second question stays open on every computer

### Requirement: An Answer to a Question That Was Moved
A plain answer or a press on the card of a question with one item SHALL close it on every computer, also after the person had moved it to another day, with or without a plan. A press is only what a button writes, word for word. A plan that can read SHALL judge all other words. The wish for another text of a draft SHALL leave it open. An answer from before the move SHALL NOT close it. What the person types in T3 itself SHALL leave such a question open while no plan can read it.

#### Scenario: Answered on another computer
- **GIVEN** a question that the person moved to Tuesday, and no plan that can read
- **WHEN** they answer "Yes, publish it." or press its default on its card on another computer
- **THEN** it closes here too

#### Scenario: Thanks in T3
- **WHEN** they write "Great, thanks." in T3 after they moved it, and no plan can read
- **THEN** it stays open under its day

#### Scenario: A draft that waited for its day
- **GIVEN** a draft that the person moved to Tuesday
- **WHEN** they say on one computer that it went out
- **THEN** it leaves the list of every other computer
