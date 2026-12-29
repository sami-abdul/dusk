## ADDED Requirements

### Requirement: Every Line of the Talk Can Be Reached
However long the talk is, its first and its last line can be reached: the conversation SHALL scroll with the wheel, a finger and the keys, on every size of window, and so SHALL the empty chat with its examples. The chat SHALL open with the newest line in sight. While the end is in sight, it SHALL stay in sight when an answer comes and when the box or the keyboard takes room. While the person reads further up, the view SHALL stay where it is, and a button SHALL lead to the newest line. When the person sends something, the view SHALL go to their words.

#### Scenario: A long answer
- **WHEN** an answer is longer than the window and the person turns the wheel up
- **THEN** the first line of the talk comes into sight

#### Scenario: An answer comes while the person reads further up
- **WHEN** the person has scrolled up and an answer comes
- **THEN** what they read stays where it is, and one press on the button brings the newest line into sight

### Requirement: The Task for an Agent Stands There Whole
Before an agent starts in T3, the conversation SHALL show the task that it would get in a box of its own, with its lines, as plain words, and nothing of it SHALL be cut. A mark, the address of a link or a comment in it SHALL stand there as written. What stands there and what the agent gets SHALL be the same letters. Signs that nobody sees or that turn the direction of the text SHALL be in neither. A task that is longer than a plan's answer may be SHALL be refused with the whole answer. While the talk could tell of a hidden group, the task SHALL be left out with the words around it. A yes SHALL count only from a page that had this task on it, and any other page SHALL be told to load itself again.

#### Scenario: A long task
- **WHEN** the plan writes a task of 1,800 letters with a list of five lines, and the person says yes
- **THEN** the box had all of it with its lines, and the first message of the agent has the same letters

#### Scenario: A page from before the update
- **WHEN** a page that cannot show the task sends a yes
- **THEN** no agent starts, and the page says to load it again and read the task first

#### Scenario: Yes, but less
- **WHEN** the person answers the question with "yes, but only the first two"
- **THEN** the plan knows the task that it had proposed, and the conversation asks again with the shorter one
