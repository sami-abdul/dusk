## ADDED Requirements

### Requirement: A Linked Question Closes Only With Its Answer
A closing block that asks for nothing SHALL leave the open question of a linked thread open, unless it is a DONE that came in the question's own run with no message in between, or a DONE that no message of a person led to after the question's default was due. RUNNING SHALL never close a question. A later question in the thread SHALL still replace the one before it, and any words of a person in T3 SHALL still count as the answer. A prompt that T3's scheduler sends SHALL NOT count as words of a person, and neither SHALL an answer from this inbox to another card of the thread. What was written before the first start with this rule SHALL be read as before, and so SHALL what the agents of a machine passed over before a person connected it. A run that fails after the agent went on from an open question SHALL get a card beside that question.

#### Scenario: Another agent's message on a linked machine
- **WHEN** a question waits on a linked machine, another agent writes in its thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: Two of three points answered
- **WHEN** one card of a linked machine asks for three things, the operator answers two, one after the other, the server restarts, and the agent says DONE to each
- **THEN** the card is still open with the third

#### Scenario: A schedule
- **WHEN** a question waits on a linked machine, T3 sends the prompt of a schedule that a person made into its thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: Connected now
- **WHEN** a person connects a machine whose agents asked something and then said DONE to another agent
- **THEN** that question gets no card

#### Scenario: A question back from the card
- **WHEN** the operator asks something back on the card of a linked machine and the agent answers DONE
- **THEN** the card is still open and takes an answer

### Requirement: A Linked Card Opened Again Stays Open
A card that comes over the connection to T3, of a linked machine or of this computer, SHALL stay open after the operator opened it again, whether it holds a question or tells of a failed run, until it is answered, on the card or by a message a person writes in T3 after that, or until its thread leaves T3's list or a person goes back in T3 to before its turn, both after that. A DONE and another question of the agent SHALL NOT close it, and neither SHALL a restart or anything T3 showed until then. When the agent asks the same again, the card SHALL show the newer question. It SHALL take an answer like any other card. While its machine is not linked any more, or its thread is not in T3's list, the card SHALL stay open, and an answer SHALL say why it cannot go out. The card of a question or an approval of T3's own SHALL close again once T3 does not wait for it.

#### Scenario: Opened again after a DONE
- **WHEN** a card of a linked machine closed, the operator opens it again, and T3 sends the thread again
- **THEN** the card is open, and an answer on it goes out

#### Scenario: A failed run
- **WHEN** a run failed, the operator answered its card, the agent goes on, ends well or fails again, and the operator opens the card again
- **THEN** the card is open after the next reads and a restart, and takes another answer

#### Scenario: The agent goes on
- **WHEN** the operator opens such a card again, another agent writes in its thread, the agent says DONE and then asks something else
- **THEN** both cards are open

#### Scenario: Not in T3's list
- **WHEN** the thread of a closed card was archived, and the operator opens the card again and answers it
- **THEN** the card stays open and the answer says that the thread is archived

#### Scenario: Answered in T3 later
- **WHEN** the operator opens such a card again and a person then writes in the thread in T3
- **THEN** the card closes

#### Scenario: A person goes back
- **WHEN** the operator opens such a card again and a person then goes back in T3 to before the question
- **THEN** the card closes
