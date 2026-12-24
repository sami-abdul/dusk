## ADDED Requirements

### Requirement: One List Of Workstreams
`GET /api/workstreams` SHALL answer with the groups, the workstreams in them, and how far the finding is. A workstream SHALL be one thing the person works on, and a group the area it belongs to. No workstream SHALL stand for a machine or for threads without a project. The answer SHALL count a workstream's threads and open asks and SHALL NOT list its threads. It SHALL carry hidden groups and workstreams too, marked as hidden. Before Dusk first looked, the list SHALL be empty and SHALL say that nothing was looked for yet. A machine whose threads have not arrived SHALL be named as missing.

#### Scenario: Before the first look
- **WHEN** Dusk has not looked for workstreams yet
- **THEN** the answer holds the groups of the settings file, no workstream, and the state "never"

#### Scenario: A linked machine is offline
- **WHEN** the machine "Studio" is linked and has not sent its threads
- **THEN** the answer names "Studio" among the machines that are missing

### Requirement: Calls That Change The List
The person SHALL be able to rename, pin, hide and move a workstream to another group, to merge one into another, to move a repository or tracker project to another workstream or to one of its own, and to add, rename and hide groups. Each call SHALL answer with the whole list as it is afterwards, and the live stream SHALL say that the list changed. A call for something that is no longer in the list SHALL answer with status 404 and say so. A name SHALL NOT be empty, longer than 60 characters, or hold characters that nobody can see. Hiding a group SHALL hide it in Settings and on every other screen too, and the other way round.

#### Scenario: Another window merged it away
- **WHEN** the person renames a workstream that another window merged into another one
- **THEN** the call answers that the workstream is no longer in the list, and nothing changes

#### Scenario: An empty name
- **WHEN** the person saves a name of spaces only
- **THEN** the call is refused with a reason in words, and the old name stays
