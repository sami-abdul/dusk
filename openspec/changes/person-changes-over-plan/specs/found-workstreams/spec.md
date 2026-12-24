## ADDED Requirements

### Requirement: The Person's Changes Lie Over The Plan's Answer
What a plan said last SHALL lie over what the rules found, and what the person changed SHALL lie over that. What is kept of an answer SHALL have nothing in it that only the person said, so that taking a change back gives the list that the plan and the rules make without it, also after another answer. A change of one workstream SHALL leave every other one as it was, also when a plan had made the two of one. A workstream that the person changed SHALL be the one that has most of it, whatever a later look or a plan makes of the rest.

#### Scenario: The plan made two of one
- **WHEN** a plan made "Billing" and "Reports" of one workstream, and the person pins "Billing"
- **THEN** "Billing" is pinned, and "Reports" has the name, the group, the threads and the repository that it had

#### Scenario: Taken back after another answer
- **WHEN** the person puts "Taxes" into "Northwind", a plan then sorts the list again, and the person takes the change back
- **THEN** "Taxes" is in the group where it was found, with all that was in it

#### Scenario: A plan puts something to it
- **WHEN** the person put two workstreams together, and a plan puts a third one to them
- **THEN** all three are one, and when the person takes them apart again, the third one is where the plan put it

### Requirement: One Group For A Name That The Person Gave
A group that the person made SHALL stay one group at every later look, also when they gave it another name and began threads whose titles name it, and also when the plan's last answer knows it by its first name.

#### Scenario: A group with a new name
- **WHEN** the person makes the group "Money", a plan puts "Pension" into it, the person calls it "Finances" and then begins two threads with "Finances /"
- **THEN** "Pension" and the two new ones are in "Finances", and there is no group "Money"
