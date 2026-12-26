## ADDED Requirements

### Requirement: An Empty Inbox Says Only What Dusk Can Know
While no T3 is connected, an Inbox without open cards SHALL NOT say that the person is caught up. It SHALL say why nothing comes in, and offer a button to the place where that is fixed, when there is one. While Dusk still connects to T3 it SHALL say that. When T3 answers, the words SHALL change without a reload. T3 on this computer counts as connected while Dusk reads its history, and not while reading it fails.

While one machine answers and another one, or T3 on this computer, has not for a minute, the empty Inbox SHALL name it and say that nothing new comes in from it, with a button when that machine must be connected again. When older threads or questions were left out, it SHALL say that something may still wait in T3. While a group or a thread is picked and cards wait outside it, it SHALL say how many, also while no T3 is connected or threads were left out. The lists of snoozed and of closed cards SHALL count such cards too.

Where only the list shows, such as on a phone, an empty list SHALL say the same as the Inbox says next to the list on a wide screen, with the same button.

#### Scenario: Setup skipped
- **WHEN** a person skips setup and no T3 is connected
- **THEN** the empty Inbox says that T3 is not connected, and its button opens the connections
- **AND** it does not say that they are caught up

#### Scenario: Dusk starts
- **WHEN** Dusk has just started and still connects to T3
- **THEN** the empty Inbox says that it is connecting, and changes by itself once T3 answers

#### Scenario: T3 is closed on this computer
- **WHEN** T3 on this computer has not answered for a minute and no other machine is connected
- **THEN** the empty Inbox says that T3 there does not answer and that Dusk connects by itself once it runs

#### Scenario: A phone
- **WHEN** a person opens an Inbox without open cards on a phone, with or without T3
- **THEN** the list shows the same words as a wide screen, and the same button

#### Scenario: A laptop that sleeps
- **WHEN** T3 is connected, nothing is open and another machine is offline
- **THEN** the empty Inbox says that they are caught up and that nothing new comes in from this machine

#### Scenario: A machine that must be connected again
- **WHEN** T3 is connected, nothing is open and another machine has refused for a minute
- **THEN** the empty Inbox says that this machine must be connected again, with a button to the connections

#### Scenario: Another T3 is open on this computer
- **WHEN** Dusk was set up with another T3 than the one that is open on this computer, and another machine is connected
- **THEN** the empty Inbox says that, and not that T3 on this computer does not answer

#### Scenario: Cards in another group
- **WHEN** a group without open cards is picked and cards wait in another one
- **THEN** the empty Inbox does not say that the person is caught up, but how many cards wait outside this view

#### Scenario: Snoozed cards in another group
- **WHEN** a group is picked and the only snoozed card belongs to another one
- **THEN** the list of snoozed cards says that one snoozed card is outside this view, and not that nothing is snoozed

#### Scenario: T3 here ends the connection while its history is read
- **WHEN** T3 on this computer refuses the connection and Dusk still reads its history
- **THEN** the empty Inbox says that the person is caught up
- **AND** Health says that the threads of this computer show but cannot be answered

#### Scenario: The history of T3 here cannot be read
- **WHEN** T3 on this computer is closed, no other machine is connected and every attempt to read its history fails
- **THEN** the empty Inbox says that T3 is not connected or does not answer, and not that the person is caught up

#### Scenario: T3 is closed here while another machine answers
- **WHEN** T3 on this computer has not answered for a minute, its history cannot be read, and another machine is connected
- **THEN** the empty Inbox says that T3 on this computer does not answer and that nothing new comes in from it

#### Scenario: A search that finds nothing
- **WHEN** the person typed a search and no card matches
- **THEN** the Inbox says that no card matches, with or without T3
