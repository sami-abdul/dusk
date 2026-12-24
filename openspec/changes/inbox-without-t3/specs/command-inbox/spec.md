## ADDED Requirements

### Requirement: An Empty Inbox Says Only What Dusk Can Know
While no T3 is connected, an Inbox without open cards SHALL NOT say that the person is caught up. It SHALL say why nothing comes in, and offer a button to the place where that is fixed, when there is one. While Dusk still connects to T3 it SHALL say that. Where only the list shows, such as on a phone, these words and the button SHALL stand in the list. When T3 answers, the words SHALL change without a reload.

While one machine answers and another one, or T3 on this computer, has not for a minute, the empty Inbox SHALL name it and say that nothing new comes in from it. When older threads or questions were left out, it SHALL say that something may still wait in T3.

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

#### Scenario: A phone without T3
- **WHEN** the same person opens the Inbox on a phone
- **THEN** the list shows the same words and the button

#### Scenario: A laptop that sleeps
- **WHEN** T3 is connected, nothing is open and another machine is offline
- **THEN** the empty Inbox says that they are caught up and that nothing new comes in from this machine

#### Scenario: T3 is closed here while another machine answers
- **WHEN** T3 on this computer has not answered for a minute, its history cannot be read, and another machine is connected
- **THEN** the empty Inbox says that T3 on this computer does not answer and that nothing new comes in from it

#### Scenario: A search that finds nothing
- **WHEN** the person typed a search and no card matches
- **THEN** the Inbox says that no card matches, with or without T3
