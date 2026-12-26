## MODIFIED Requirements

### Requirement: Operator-Opened T3 Thread Scope
The system SHALL include every unsettled thread that is the person's, subject to archive, deletion and title exclusions. A thread SHALL be the person's when they opened it in T3, when T3's own command opened it, and from their first own message in it on when another agent or a scheduled task opened it. Until then such a thread SHALL be included only while T3 itself waits in it for an approval or an answer. A part of another thread's work, such as a subagent, a delegated task or a fork, and the old copy of a thread that moved to another machine SHALL stay out. The system SHALL close cached asks of threads it leaves out when T3 confirms whose they are. A settled override or settlement newer than any reopening SHALL hide the thread, its asks and native requests.

#### Scenario: Agent-opened root thread is excluded from Inbox and Workstreams
- **WHEN** an agent or a scheduled task opens a thread, and a run in it fails or ends with `NEEDS YOU`
- **THEN** neither Needs you nor the command palette includes it, nothing alerts, and a successful lookup closes its legacy asks

#### Scenario: T3 waits in a thread that an agent opened
- **WHEN** T3 waits for an approval or an answer in a thread without a parent, whoever opened it
- **THEN** until T3 has the answer, Needs you has a card for it and the command palette lists the thread

#### Scenario: The person writes in a thread that an agent opened
- **WHEN** a person writes there, or answers a question of T3 there with words, in T3 or in Dusk
- **THEN** its asks and failed runs count from then on as in a thread of their own, and an ask from before that comes up neither as a card nor as an alert

#### Scenario: A thread that T3's command opened
- **WHEN** somebody opens a thread with `t3 thread start`
- **THEN** its asks, its failed runs and what T3 waits for there count as in a thread the person opened in T3, because T3 does not say who typed the command

#### Scenario: A thread that moved
- **WHEN** a person moves a thread to another paired machine
- **THEN** the thread there is included, with one card for each ask, and its old copy is not

#### Scenario: Settlement between syncs
- **WHEN** T3 confirms settlement for a cached thread
- **THEN** it leaves the command palette and its outstanding asks close with reason `settled_in_t3`

#### Scenario: Completed turn
- **WHEN** a turn ends with RUNNING text but has no unfinished running or starting run
- **THEN** the command palette still lists the thread, no longer counts it as running, and counts its open asks as blocked
