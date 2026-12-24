## ADDED Requirements

### Requirement: One Press Starts One Thread
A new thread SHALL start over the connection to the T3 of the picked machine, and only while that connection may write. The command, the first message and the thread SHALL get IDs made from the press, the machine, the project and the words, so each further try of the same press is the same command to T3, also after a restart of the app or of its computer, or a reload of the page. A start that T3 confirmed SHALL be answered from that record and sent no more. While one try runs, a second one of the same press SHALL NOT go out. Once T3 has said why it made no thread, that press SHALL be over, and the next one SHALL be a start of its own. A failure for which T3 gives no known reason, and a further try that never got as far as T3, SHALL leave the outcome unknown and the press open. A press that went over the connection before SHALL NOT run the `t3` command of this computer, which knows no IDs, until the person has said that the thread is not in T3.

The thread SHALL run with the freedom that the machine's T3 gives new threads of that project, read from T3 right before the start. The app SHALL NOT choose a freedom of its own. When that setting cannot be read, nothing SHALL be sent.

#### Scenario: The answer gets lost
- **WHEN** T3 takes a start, the connection breaks before its answer, and the person presses "Try again" once the machine is back
- **THEN** T3 has one thread with one first message, and the window says that it started

#### Scenario: This computer is no longer connected
- **WHEN** the answer to a start on this computer got lost, its pairing is gone by then, and the person takes the message back and sends it unchanged
- **THEN** nothing runs, and the window asks them to look in T3 first
- **AND** "Try again" there starts the thread through the `t3` command

#### Scenario: Two windows and one press
- **WHEN** a page is reloaded while its start is on the way, and the person tries again there
- **THEN** T3 has one thread

#### Scenario: Another text
- **WHEN** the outcome of a start is not known and the person changes the message and starts again
- **THEN** the window has said that the first one may run too, and the new start is a thread of its own

#### Scenario: A person who lets agents ask first
- **WHEN** T3 on Studio is set to ask before an agent changes something
- **THEN** a thread started from the app on Studio asks too
