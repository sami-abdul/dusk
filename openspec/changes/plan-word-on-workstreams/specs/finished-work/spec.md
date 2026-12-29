## MODIFIED Requirements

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
