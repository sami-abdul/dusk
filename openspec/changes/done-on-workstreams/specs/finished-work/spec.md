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
When a plan has read the newest message of an agent, its word SHALL decide whether something is finished, what it is and how to look at it. Until then, and without a plan, a piece SHALL count as finished when all of these hold: the newest message ends with the state `DONE`, names nothing that the agent needs from the person and nothing that the agent does next by itself, the person has written in that thread at least once and nothing since the report, and there is something to look at. Something to look at SHALL be a file that T3 saw change, a pull request that the agent opened or linked, or a page, a pull request or a file that the report itself links or shows as a whole, and not a line of it. Who began the last run SHALL make no difference, and neither SHALL a look at the files that T3 could not take. A report SHALL count with all that changed from the run on that took the last words of the person, and since the report before it. A run that was at work when they wrote, and that did not take these words, SHALL NOT count. When there is nothing to look at in the newest report, the one before it SHALL count. Nothing is needed when every line from `Needs operator:` to its default says "none" and no more, or only says where the work is. Any other word there can be something that is still open, so it SHALL be left to the plan. What the agent does next SHALL be read from the default in its closing block, where "none", "wait" and no default at all name nothing, and any other line counts as a step. A line right under such a default that only says where the work is SHALL be none. A message that asks the person for something SHALL be an ask and no finished work, also when it asks in the text above or below its closing block. An offer of more work SHALL be no such ask, and neither SHALL the wish for a look at the work, since finished work is there for that. A wish that comes with something to do, such as a merge, a letter to send or a price to name, SHALL be an ask. No other rule SHALL guess from words.

#### Scenario: Without a plan
- **WHEN** no plan is picked, and an agent answers a question of the person with `DONE` at the end, changes nothing and links nothing
- **THEN** nothing is finished

#### Scenario: Work in another folder
- **WHEN** an agent works in a folder that T3 does not look at, and its report ends with `DONE` and links the pull request
- **THEN** the workstream has a finished piece that leads to the pull request

#### Scenario: The agent goes on
- **WHEN** a report ends with `DONE`, needs nothing, and has the default "I look at the live page at 12:00 tomorrow and open the next part"
- **THEN** nothing is finished yet

#### Scenario: More than "none"
- **WHEN** a report ends with `DONE` and says "None for the code. The price is still yours to approve." behind `Needs operator:`
- **THEN** nothing is finished until a plan says so

#### Scenario: A question above the closing block
- **WHEN** a report says "The new page is ready. Should I delete the old one, or keep it?" and ends with `DONE`, needs nothing and has no default
- **THEN** nothing is finished yet, and no card is made of the question

#### Scenario: The agent asks for a look
- **WHEN** a report says "The new page is ready. Can you have a look?" and ends with `DONE`, needs nothing and has no default
- **THEN** the page is finished

#### Scenario: Other agents write in the thread
- **WHEN** the person orders something, messages of other agents begin the next runs, and the last of them ends with `DONE` and a change
- **THEN** that piece is finished for the person
- **AND** a later "nothing to do" in that thread leaves it as it is

#### Scenario: The plan knows better
- **WHEN** the first look calls a piece finished, and the plan then says that the message is only a status
- **THEN** the piece leaves the list

### Requirement: Words Below The Closing Lines
When nothing stands behind `Needs operator:` in a closing block, its asks SHALL be read from the lines below it. A list there SHALL give one ask for each of its points, also with blank lines between them or with words above it, and a question with a list of answers SHALL be one ask. A list below words on the line itself SHALL be read in the same way, and so SHALL one that begins on that line. Words above a list that ask nothing SHALL stand with each of its asks, and a question or an order there SHALL keep the points as its details, unless they ask something themselves. What stands first in a line, a dash or a number, SHALL say whether it is a point. Under `NEEDS YOU` and `FAILED` only a bare "none" SHALL mean that nothing is needed, and any other words SHALL be an ask. Under `RUNNING` and `DONE` words such as "none until Monday" and "nothing new" SHALL be no ask, and a question or a request behind them SHALL be one. The list below an empty `Default:` SHALL be read like the one of the asks. A default right below a point SHALL be for that point alone, and words with a default right below them SHALL be an ask of their own, so that no ask ends up in the default of another one. In a list of defaults each SHALL go to the point with its number, or else to the one in its place, and a single default SHALL be for all points. A default for several asks SHALL change neither the kind of the card nor how urgent it is. What stands above a list of defaults SHALL count for each of them when Dusk decides whether one press may send it. It SHALL make no difference whether these words are in bold, in a list, in a heading or in a code block. As soon as a message has an ask, no word from its closing block on SHALL be lost: what belongs to none of the asks SHALL stand with the one above it, and SHALL change neither the kind of the card nor how urgent it is. This SHALL hold for the cards of the Inbox as well, on this computer and on a linked machine. An ask that an earlier version showed as one question and this one shows as a list SHALL stay the same ask: an answer to it SHALL close it, and one that had its answer SHALL stay closed.

#### Scenario: The ask stands in a list
- **WHEN** a message ends with `DONE` and has "- Approve the new price" on the line below `Needs operator:`
- **THEN** nothing is finished yet

#### Scenario: Two asks in a list
- **WHEN** a message ends with `NEEDS YOU` and has two points on the lines below `**Needs operator:**`, with one default after them
- **THEN** its card asks both, each with that default

#### Scenario: A default below each point
- **WHEN** a message ends with `NEEDS YOU` and has two points below `Needs operator:`, each with a line `Default:` of its own and a blank line between them
- **THEN** its card asks both, each with its own default

#### Scenario: A list that begins on the line
- **WHEN** a message ends with `NEEDS YOU` and has "1. Approve the new price" behind `Needs operator:`, with "2." and "3." on the lines below
- **THEN** its card asks all three

#### Scenario: One default for several asks
- **WHEN** a message asks to pick a colour and to pick a font, and one default below them says "sign in to the shop on Friday"
- **THEN** its card is no card for a sign-in, and it is not urgent

#### Scenario: A list of defaults that sends something
- **WHEN** a message asks two questions, and "I will send both to the client:" stands above the list of their defaults
- **THEN** neither default goes out with one press

#### Scenario: An answer from before the update
- **WHEN** Dusk on another computer still shows two points as one question, and the person answers that there
- **THEN** the card with both points closes here

#### Scenario: More than "none" while the agent waits
- **WHEN** a message ends with `NEEDS YOU` and says "None. I still need your VAT number." behind `Needs operator:`
- **THEN** its card asks for the number

#### Scenario: Words that belong to no ask
- **WHEN** "What I did:" and a list of it follow below the only ask of a message
- **THEN** its card asks one thing, and shows these lines below it

#### Scenario: A remark below the closing block
- **WHEN** a message asks to pick a layout, and below its default stands "I log in to the shop tomorrow"
- **THEN** its card asks for the layout and shows that line, and is no card for a sign-in

### Requirement: Where Finished Work Stands
The standings SHALL be in this order: needs you, done, moving, waiting, quiet. A workstream with finished work SHALL be done, also while an agent works in it, unless something in it needs the person. One that needs the person SHALL name its finished work all the same. Every finished piece SHALL say in one line what is finished, and SHALL have its thread, the machine, the message that says so and the time of it. It SHALL say how to look at it and where that opens as far as that is known, and never a guess. The same SHALL hold for a thread on this computer and for one on another machine, since T3 on each of them says it over its connection. Without a T3 that is connected in this way there SHALL be no finished work. A piece SHALL be out of the list while its thread is settled, archived or put away for a while in T3, and SHALL be there again with its thread. Right after a restart, before Dusk has looked again, what an agent asks there now SHALL count as well.

#### Scenario: Another agent is still at work
- **WHEN** one thread of a workstream has finished its work and another one runs
- **THEN** the workstream is done, not moving

#### Scenario: A question is open too
- **WHEN** one thread has finished its work and another one asks the person something
- **THEN** the workstream needs the person, and its finished piece is there as well

### Requirement: How It Ends
A finished piece SHALL end when the person writes in its thread, in Dusk or in T3, or goes back in it to before the piece, when the person says that it looks good, when the agent asks the person something in that thread, and when the agent finishes something newer there. After 14 days it SHALL end by itself. What ended SHALL stay in the detail of the workstream with its day. When the person disconnects a machine, nothing that its agents wrote SHALL stay in Dusk.

#### Scenario: The person answers in T3
- **WHEN** the person writes in the thread on another machine
- **THEN** the piece is gone from the list within the time that Dusk takes to hear of it

#### Scenario: The person puts the thread away
- **WHEN** the person settles the thread in T3, and opens it again the next day without writing in it
- **THEN** the piece is gone from the list meanwhile, and is there again the next day

#### Scenario: Nobody looks
- **WHEN** a piece is 14 days old
- **THEN** the workstream is no longer done, and its detail says what was finished and when

### Requirement: Looks Good
The person SHALL be able to say that a finished piece looks good. That SHALL send nothing to anybody, SHALL be kept by Dusk alone, over a restart too, and SHALL be taken back with Undo. It SHALL hold for that piece and no other. For a piece that is gone already, or that a newer one has replaced, the call SHALL answer with the list and with no error.

#### Scenario: The next piece
- **WHEN** the person says that a piece looks good, and the agent finishes something else in the same thread later
- **THEN** the workstream is done again, with the new piece

### Requirement: Say What To Change
The person SHALL be able to write to the agent about a finished piece. The message SHALL go into the thread of that piece, on whichever machine it is, the way an answer to a card goes, and SHALL arrive once however often the page sends it. Once T3 has it, the piece SHALL end. When the agent has finished something newer meanwhile, when the person has written in that thread since, on any device, or when T3 itself waits for an answer of the person there, the message SHALL NOT go out, and the answer SHALL say so in words. A newer report that nobody has judged yet SHALL count as something newer, because the message would take it off the list unseen.

#### Scenario: The answer got lost
- **WHEN** the page sends the same message a second time because the first answer never arrived
- **THEN** the agent has it once

#### Scenario: Two devices
- **WHEN** the person sends what to change on the phone, and then again on the computer, which still shows the piece
- **THEN** the agent has it once, and the computer says that the person has written there since
