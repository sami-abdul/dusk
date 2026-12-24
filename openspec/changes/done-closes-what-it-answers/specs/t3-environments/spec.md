## ADDED Requirements

### Requirement: A Linked Question Closes Only With Its Answer
A closing block that asks for nothing SHALL leave the open question of a linked thread open, unless it came in the question's own run with no message in between, or the question's default was due and no message from this inbox led to it. A question written before the first start with this rule, or before the machine was linked, SHALL be read as before. A later question in the thread SHALL still replace the one before it, and any words of a person in T3 SHALL still count as the answer.

#### Scenario: Another agent's message on a linked machine
- **WHEN** a question waits on a linked machine, another agent writes in its thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: A question back from the card
- **WHEN** the operator asks something back on the card of a linked machine and the agent answers DONE
- **THEN** the card is still open and takes an answer

### Requirement: A Linked Card Opened Again Stays Open
A card of a linked machine that the operator opened again SHALL stay open until it is answered or something newer settles it: a message of a person in T3, a new question of the agent, or a settled thread. What T3 showed until then SHALL NOT close it. It SHALL take an answer like any other card. When its machine is not linked any more, or its thread left T3's list, the card SHALL stay open, and an answer SHALL say why it cannot go out.

#### Scenario: Opened again after a DONE
- **WHEN** a card of a linked machine closed, the operator opens it again, and T3 sends the thread again
- **THEN** the card is open, and an answer on it goes out

#### Scenario: Answered in T3 later
- **WHEN** the operator opens such a card again and a person then writes in the thread in T3
- **THEN** the card closes
