## ADDED Requirements

### Requirement: The Person's Changes Lie Over The Plan's Answer
What a plan said last SHALL lie over what the rules found, and what the person changed SHALL lie over that. What is kept of an answer SHALL have nothing in it that only the person said, so that taking a change back gives the list that the plan and the rules make without it, also after another answer. A change of one workstream SHALL leave every other one as it was, also when a plan had made the two of one. A workstream that the person changed SHALL be the one that has most of it, whatever a later look or a plan makes of the rest. One that they moved SHALL take no larger workstream along out of another group: then both SHALL stand. A plan SHALL be able to make one workstream of one that they moved and another there, and that SHALL stay so when they take the move back. It SHALL NOT do so where only their word has the moved one with another client than a title or a border says.

#### Scenario: The plan made two of one
- **WHEN** a plan made "Billing" and "Reports" of one workstream, and the person pins "Billing"
- **THEN** "Billing" is pinned, and "Reports" has the name, the group, the threads and the repository that it had

#### Scenario: Taken back after another answer
- **WHEN** the person puts "Taxes" into "Northwind", a plan then sorts the list again, and the person takes the change back
- **THEN** "Taxes" is in the group where it was found, with all that was in it

#### Scenario: A plan puts something to it
- **WHEN** the person put two workstreams together, and a plan puts a third one to them
- **THEN** all three are one, and when the person takes them apart again, the third one is where the plan put it

#### Scenario: A plan makes one of a moved one and another
- **WHEN** the person puts "Taxes" into "Northwind", and a plan makes one workstream of it and "Billing" there
- **THEN** the two are one at every later look, and "Billing" is still in "Northwind" when the person takes the change back

#### Scenario: Its thread gets the title of a larger one
- **WHEN** the person moves "Audit" from "Northwind" to "Contoso", and its only thread is then called "Northwind: Reports"
- **THEN** "Audit" stands in "Contoso" with that thread, and "Reports" is in "Northwind" with all that it had

#### Scenario: A plan puts a thread of the other group into a moved one
- **WHEN** the person puts "Taxes" into "Northwind", a plan puts the thread "Northwind: Exports" into it, and the person takes the change back
- **THEN** that thread is still in "Northwind"

#### Scenario: Another client's work
- **WHEN** the person puts "Shop" into "Northwind", its thread is called "Contoso / Shop", and a plan makes one workstream of it and "Billing" there
- **THEN** both stand in "Northwind" as they were, and a thread of "Northwind" does not go into "Shop" either

### Requirement: One Group For A Name That The Person Gave
A group that the person made SHALL stay one group at every later look, also when they gave it another name and began threads whose titles name it, and also when the plan's last answer knows it by its first name.

#### Scenario: A group with a new name
- **WHEN** the person makes the group "Money", a plan puts "Pension" into it, the person calls it "Finances" and then begins two threads with "Finances /"
- **THEN** "Pension" and the two new ones are in "Finances", and there is no group "Money"
