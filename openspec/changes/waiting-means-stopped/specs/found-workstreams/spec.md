## ADDED Requirements

### Requirement: Waiting Means Stopped
A workstream SHALL be waiting only when it stands still until somebody else does something, that is, when all of this holds: nothing in it waits for the person, no agent is at work, the person has no next step there, something waits for somebody else, and nothing that was begun goes on. Begun is an open pull request or a task in progress. A pull request goes on unless somebody else's review is all that it waits for. One with failed checks, a merge conflict or requested changes is for whoever made it as well. A task goes on while its last change is no older than two days, unless its state says that it is held up, or somebody else's review is all that its pull requests wait for and they are in the same workstream. A task in progress of the person's that waits for a review like that SHALL NOT need them, however late it is, and SHALL NOT be their next step. A workstream SHALL name the people who hold it up only while it is waiting, and its sentence SHALL then say what it waits for. For a task whose pull request waits for a review that is the reviewer, and not whoever has the task. What waits for others in any other workstream SHALL stand in its detail only.

#### Scenario: Everything is with one reviewer
- **WHEN** the only pull request of a workstream waits for a review by Theo, no agent runs, and the person's own task is the one that the pull request is for
- **THEN** the workstream is waiting, names Theo, says that everything waits for Theo's review with the title of the pull request, and has no next step

#### Scenario: One of four
- **WHEN** one of four open pull requests waits for a review by Theo and the others wait for nobody
- **THEN** the workstream is not waiting and names nobody, and its detail says that Theo has a review to do

#### Scenario: A late task of the person's that Theo reviews
- **WHEN** a task of the person's was due two days ago, and its only pull request waits for a review by Theo
- **THEN** the workstream is waiting and names Theo, and does not say that it needs the person

#### Scenario: The build is red too
- **WHEN** the only pull request waits for a review by Theo and its checks have failed
- **THEN** the workstream is not waiting and names nobody

#### Scenario: Somebody is on another task
- **WHEN** a task of Omar's is late, and somebody moved another task in progress since yesterday
- **THEN** the workstream is moving and names nobody

#### Scenario: Beside a task that somebody has put down
- **WHEN** a task of Omar's is late, and the last change of another task in progress is three days old
- **THEN** the workstream is waiting, names Omar, and does not say that everything waits for that task

#### Scenario: The person is needed too
- **WHEN** a workstream has a review for the person and another one for Mira
- **THEN** it needs the person and names nobody, and its detail has both reviews with whom each waits for
