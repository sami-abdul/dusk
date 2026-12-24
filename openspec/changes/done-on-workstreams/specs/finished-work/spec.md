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

### Requirement: Done In The List
The Workstreams page SHALL have a tab "Done" right after "Needs you", with its number on bright green while that is above zero. The row of a done workstream SHALL have a mark of its own, the word "Done" on bright green, what is finished in place of where the work stands, how to look at it in place of the next step, and the time since it was finished. On a phone, what comes next SHALL have two lines there. The search SHALL find a workstream by what is finished in it.

Bright green SHALL mean finished work and nothing else on this page. No state SHALL be told by colour alone, and every word SHALL have a contrast of at least 4.5 to 1 in light and in dark, also under the mouse and on the chosen row.

Beside "Workstreams" in the sidebar a green dot SHALL stand while anything is done, on a phone too. No alert and no sound SHALL come with it.

#### Scenario: Three of forty
- **WHEN** agents have finished something in three of forty workstreams
- **THEN** the tab says "Done" with 3 in green, and each of the three rows says "Done", what is finished and how to look at it

#### Scenario: Nothing is done
- **WHEN** no agent has finished anything
- **THEN** the tab has its number in the colour of the others, and no dot stands in the sidebar

### Requirement: Done In The Panel
The panel of a workstream with finished work SHALL have a part "Done" right after "Needs you", and SHALL open on it unless something there needs the person first. It SHALL say what is finished, since when and in which thread, how to look at it, with a button that says where it leads. Below that it SHALL show what the agent wrote as formatted text, and of a long text as much as there is room for, with a button for the rest. With several finished pieces the newest SHALL be open, and the others SHALL follow in one line each. What is open SHALL stay open: what another agent finishes meanwhile SHALL come in as a line under it, and from the first press or key in the panel on, a question that comes in SHALL show in the switch and SHALL NOT take its place. What was finished before SHALL stand under "About".

The two ways on SHALL stay in sight while the text scrolls: "Looks good", which says that nothing is sent, and a field "Say what to change", which Enter sends. A second press that comes at once SHALL do nothing to the piece that follows.

#### Scenario: A question is open too
- **WHEN** the person presses a workstream with an open question and a finished piece
- **THEN** the panel opens on the question, and "Done" stands beside it in the switch

#### Scenario: A press that Undo takes back
- **WHEN** the person presses "Looks good" on the only finished piece of a workstream
- **THEN** the row says at once how the work stands now and keeps its place, and it goes where it belongs once the notice with Undo has gone

### Requirement: The Words Of The Person Are Never Lost
What the person writes about a finished piece SHALL take the way of a reply to a card. The piece SHALL leave the list at once when T3 has it, and the row SHALL say that the agent has it. While T3 does not have it, the piece SHALL stay, the panel and the row SHALL say how the message stands, and the person SHALL be able to edit or remove it. A message that did not go out SHALL come back into the field, with the reason. When it can have arrived all the same, the panel SHALL say so and SHALL NOT send it again by itself. What was typed and not sent SHALL be kept when the person looks at other work.

A piece can leave the list while words about it have not gone out. When its agent asks the person something by then, they SHALL go into the reply box of that question, with their files, under a line that says that they were written for something else or that they may have arrived. Without such a question they SHALL stand where their field was, with the reason and a way to copy and to drop them, and the row SHALL say so. Neither of the two SHALL send anything.

#### Scenario: T3 does not answer
- **WHEN** the person writes what to change while T3 is out of reach
- **THEN** the piece stays, its row says that the words wait, and it leaves once T3 has them

#### Scenario: The agent asks something instead
- **WHEN** the person types what to change, and the piece leaves the list because its agent asks something
- **THEN** the words are in the reply box of that question, and a line above them says that they were typed for something else

#### Scenario: The person looked at it on the phone
- **WHEN** the person has typed something on the computer, and says on the phone that the piece looks good
- **THEN** the panel on the computer shows the typed words with "Copy it" and "Drop it"

#### Scenario: Something newer is there
- **WHEN** the agent has finished something newer in that thread before the message goes out
- **THEN** nothing is sent, the words are back in the field, and the newer piece is what the panel shows
