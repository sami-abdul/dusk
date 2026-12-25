## ADDED Requirements

### Requirement: One Press on a Card Starts One Agent
Words on a card without a thread SHALL start their thread over the connection to the T3 of the machine that the box named, with IDs made from the press, the machine, the project and the person's words, as for "Start a new thread". The text that went out first SHALL be kept and sent again unchanged for each further try of that press. A start that T3 confirmed SHALL be answered from the record and sent no more. After a sure refusal the card SHALL be free again and the words SHALL stay with the reason. T3 can make a thread and fail on its first message, so a thread on its list SHALL NOT count as an answer to the start. While nobody knows the outcome, other words for the same card SHALL NOT start a second thread: they SHALL go to the first one once T3 lists it with a run, SHALL wait while its machine is away or was asked a moment ago, and SHALL start one of their own only when T3 is there and after three minutes still lists no thread with a run. When the first press is tried again and another agent has the card by then, nothing SHALL go out, and the words SHALL stay for the person to edit.

The box SHALL begin with the plan, the model and the effort that the person picked for tidying, while that plan can start a thread on that machine: T3 there has it with that model, turned on, signed in and not used up. Otherwise T3 SHALL pick them as for any new thread of that project. The person SHALL be able to pick others. The thread SHALL run with the freedom that T3 gives new threads of that project, and SHALL NOT get more than that.

#### Scenario: The plan for tidying is on this computer alone
- **WHEN** a plan is picked for tidying, and the person picks a linked machine in the box that does not have it
- **THEN** the box shows the plan that T3 picks for new threads there, and the thread runs on it

#### Scenario: The answer gets lost
- **WHEN** T3 takes the start, the connection breaks before its answer, and the message goes out again
- **THEN** T3 has one thread with one first message, and the card belongs to it

#### Scenario: T3 fails on the first message
- **WHEN** T3 makes the thread, lists it, and stops before it has the person's words
- **THEN** the words go out again under the same press, and the thread that is there gets them

#### Scenario: Another agent by then
- **WHEN** the first try got no answer, the person started another agent on the card meanwhile, and the first message is tried again
- **THEN** neither agent gets it, and the card says to edit the words

#### Scenario: A reload in the middle
- **WHEN** the person reloads the page while the start is on its way
- **THEN** the words are still there, go on under the same press, and T3 has one thread

#### Scenario: Two windows
- **WHEN** two windows send words on the same card at once
- **THEN** one thread starts, and the words of the other window reach it as a second message

#### Scenario: A task changes between two tries
- **WHEN** the outcome of the first try is not known and a task of the card changes before the next one
- **THEN** the next try is the same start to T3
