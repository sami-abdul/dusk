## ADDED Requirements

### Requirement: What Counts As Finished
Finished work SHALL be a piece of work that the person ordered in one of their own threads, that the agent says is done, and that the person can look at or try. A thread that works for another agent SHALL have none. A status, an answer to a question, a word that there was nothing to do, and a step that only the agent cares about SHALL be none. An agent that still works on something else SHALL be able to have a finished piece. A thread SHALL have one finished piece at most, the newest.

#### Scenario: An agent finishes what it was asked for
- **WHEN** the person asks an agent for a new checkout page, and the agent changes files, opens a pull request and says that it is done
- **THEN** the workstream has a finished piece that names the checkout page and leads to the pull request

#### Scenario: A worker reports to another agent
- **WHEN** a thread that another agent started says that its part is done
- **THEN** nothing is finished for the person

### Requirement: Facts Before The Plan
When a plan has read the newest message of an agent, its word SHALL decide whether something is finished, what it is and how to look at it. Until then, and without a plan, a piece SHALL count as finished only when all of these are known: the message ends with the state `DONE`, it names nothing that the agent needs from the person, it is newer than the last words of the person, it belongs to a run that the person began with a message of their own, and that run changed something. No rule SHALL guess from other words.

#### Scenario: Without a plan
- **WHEN** no plan is picked, and an agent answers a question of the person without changing anything, with `DONE` at the end
- **THEN** nothing is finished

#### Scenario: The plan knows better
- **WHEN** the first look calls a piece finished, and the plan then says that the message is only a status
- **THEN** the piece leaves the list

### Requirement: Where Finished Work Stands
The standings SHALL be in this order: needs you, done, moving, waiting, quiet. A workstream with finished work SHALL be done, also while an agent works in it, unless something in it needs the person. One that needs the person SHALL name its finished work all the same. Every finished piece SHALL say in one line what is finished, and SHALL have its thread, the machine, the message that says so and the time of it. It SHALL say how to look at it and where that opens as far as that is known, and never a guess. The same SHALL hold for a thread on this computer and for one on a linked machine.

#### Scenario: Another agent is still at work
- **WHEN** one thread of a workstream has finished its work and another one runs
- **THEN** the workstream is done, not moving

#### Scenario: A question is open too
- **WHEN** one thread has finished its work and another one asks the person something
- **THEN** the workstream needs the person, and its finished piece is there as well

### Requirement: How It Ends
A finished piece SHALL end when the person writes in its thread, in Dusk or in T3, when the person says that it looks good, when the agent asks the person something in that thread, and when the agent finishes something newer there. After 14 days it SHALL end by itself. What ended SHALL stay in the detail of the workstream with its day.

#### Scenario: The person answers in T3
- **WHEN** the person writes in the thread on another machine
- **THEN** the piece is gone from the list within the time that Dusk takes to hear of it

#### Scenario: Nobody looks
- **WHEN** a piece is 14 days old
- **THEN** the workstream is no longer done, and its detail says what was finished and when

### Requirement: Looks Good
The person SHALL be able to say that a finished piece looks good. That SHALL send nothing to anybody, SHALL be kept by Dusk alone, over a restart too, and SHALL be taken back with Undo. It SHALL hold for that piece and no other. For a piece that is gone already, or that a newer one has replaced, the call SHALL answer with the list and with no error.

#### Scenario: The next piece
- **WHEN** the person says that a piece looks good, and the agent finishes something else in the same thread later
- **THEN** the workstream is done again, with the new piece

### Requirement: Say What To Change
The person SHALL be able to write to the agent about a finished piece. The message SHALL go into the thread of that piece, on whichever machine it is, the way an answer to a card goes, and SHALL arrive once however often the page sends it. Once T3 has it, the piece SHALL end. When the agent has finished something newer meanwhile, the message SHALL NOT go out, and the answer SHALL say so in words.

#### Scenario: The answer got lost
- **WHEN** the page sends the same message a second time because the first answer never arrived
- **THEN** the agent has it once
