## ADDED Requirements

### Requirement: What Is Certain
A message SHALL stand under a task or a build for certain only when one of these is so. It names the key of the task as the tracker writes it, or in small letters with a number of three digits or more. It has the address of the task or of the pull request in it. It names the number of the pull request together with its repository. The subject of its mail does one of these. A thread of the workstream wrote it: it is the draft of that thread which the person marked as sent, or a message of the person's that begins as that draft does, with six in ten of its letters and at least forty, and was sent in the fourteen days after it. It is a reminder that Dusk wrote and the person sent. It is the answer that the person wrote in Dusk to a message that is certain. Each message SHALL say which of these it is. What a mail quotes, and what a machine or a program sent, SHALL NOT count.

#### Scenario: A key in a chat
- **WHEN** Theo writes "NW-131 is ready for you" on Slack
- **THEN** the message stands under NW-131 for certain, with the reason "Names NW-131"

#### Scenario: A draft that went out
- **WHEN** a thread that works on pull request 214 wrote a draft for Dana, and the person marks it as sent
- **THEN** it stands under that pull request for certain, with the thread as the reason, and once only when the channel brings the message itself

#### Scenario: A word that looks like a key
- **WHEN** a team has the code `IOS`, and somebody writes "it only happens on ios-18"
- **THEN** the message is at most proposed for IOS-18

#### Scenario: A notice from GitHub
- **WHEN** GitHub mails that the tests of a pull request failed
- **THEN** that mail stands under nothing

### Requirement: Whose Key It Is
A key or a repository's short name SHALL count for the task or the pull request of the group that the conversation stands in. When nothing in that group has it, it SHALL count for the only other one that has it: for certain when the conversation stands in no group or that group's own tracker uses other letters, not at all when its tracker uses the same letters, and as proposed when nobody knows its tracker. When several others have it, it SHALL count for none. Nothing SHALL cross the border of a group that is kept apart.

#### Scenario: Two clients with the same key
- **WHEN** two connected Linear accounts each have a task ENG-12, and a message in the channel of one client names ENG-12
- **THEN** it stands under the task of that client and never under the other one

#### Scenario: The address of somebody else's task
- **WHEN** a message holds the address of an ENG-12 in an account that is not connected
- **THEN** it stands under no ENG-12

### Requirement: What Is Proposed
A message SHALL be proposed for a task or a build only when that waits on somebody, the message is from them or to them and came since then, no border of a group that is kept apart lies between the two, and it speaks of the matter: it shares two telling words with the title, or it says the number, or it speaks of a review while one review waits on that person. A message SHALL be proposed for one matter at most, the one that fits best, and for none when two fit equally well, unless one is the pull request of the other. It SHALL say why it is proposed. As soon as it is certain that a message is about something, nothing SHALL be proposed for it any more.

#### Scenario: Theo speaks of what waits on him
- **WHEN** the review of "Return policy page" waits on Theo since Monday, and on Tuesday he writes "I look at the return policy tomorrow"
- **THEN** the message is proposed for that pull request, with the words that both share

#### Scenario: Small talk
- **WHEN** Theo writes "Thanks, see you on Monday" while a review waits on him
- **THEN** nothing is proposed

### Requirement: Asked Once
The person SHALL say yes or no to a message with one press, and what they said SHALL hold at every later look. A message that they said no to SHALL leave the matter and SHALL NOT be proposed again, there or anywhere else. They SHALL be able to take back what they said, and to take a certain message off a matter in the same way.

#### Scenario: Not about this
- **WHEN** the person says of a proposed message that it is not about the task, and the message is read again an hour later
- **THEN** it stands under no matter, and nobody is asked again

### Requirement: The Log Stays
What stands in the log SHALL stay when the task is done, the pull request has landed, the conversation goes on or its file is gone. It SHALL follow the task or the build into the workstream that this one is in, also when workstreams are renamed or merged, and SHALL be there again when a dismissed one comes back. The messages of a thread without a pull request SHALL stand under its pull request as soon as it has one. When the person takes a chat out of Dusk or withdraws the permission for it, its messages SHALL leave the log at once. No message of a hidden group SHALL be shown.

#### Scenario: Two workstreams become one
- **WHEN** the person merges "Checkout" into "Shop", and a pull request of "Checkout" landed last week
- **THEN** the messages about that pull request stand in "Shop"

#### Scenario: A chat that is taken out
- **WHEN** the person takes a WhatsApp chat out of what Dusk may read
- **THEN** no line of it is left in the log

### Requirement: The Part Messages
The panel of a workstream SHALL have a part "Messages" as soon as something was said about what is in it. The panel SHALL NOT begin with it by itself. There SHALL be one heading for a task together with the pull requests for it, and one for each pull request, thread or workstream that stands alone. A message that names a task and a pull request for it SHALL stand under that heading once. Under a heading the messages SHALL stand in the order in which they were written, the last three first of all and the ones before them behind one press, and after them whom the matter waits on. Each message SHALL say who wrote it, on which channel, when, and what. A press on it SHALL open its conversation in Comms. A proposed one SHALL ask whether it is about this, with the reason beside the question. One that the person says no to SHALL leave at once, with a notice that takes it back, and one that the server did not take SHALL come back with the reason.

#### Scenario: A task with its pull request
- **WHEN** Theo writes "NW-138 is nearly there" on Slack, and a day later mails about pull request 209, which is for NW-138
- **THEN** both stand under the heading of NW-138, the mail below the message

#### Scenario: Nothing was said
- **WHEN** nobody said anything about what is in a workstream
- **THEN** its panel has no part "Messages"

#### Scenario: The person says no
- **WHEN** the person presses No beside a message and then Undo
- **THEN** the message asks again whether it is about this

### Requirement: A Reminder Is A Draft
For somebody that a task or a build waits on, Dusk SHALL write the draft of a reminder with who, what, since when and the link. The draft SHALL stand in the conversation where the person last wrote to them, and by itself when there is none. It SHALL go the way of every other draft: Dusk SHALL send nothing. Asking again SHALL open the same draft as long as it was not sent or put away. The button for it SHALL stand wherever the panel says that a task or a pull request waits on somebody else.

#### Scenario: Reminding Theo
- **WHEN** the review of pull request 214 waits on Theo, the person last wrote to him on Slack, and they press "Write a reminder"
- **THEN** a draft to Theo for Slack stands in Comms, and nothing was sent

### Requirement: Only With The Person's Word
A plan SHALL read messages for the log only while the switch "Find what was said about your work" is on, which stands in Settings among what tidying does. The switch SHALL be off until the person turns it on, or agrees to a plan in a setup whose step says beside the button that the messages of the last 30 days go to it. Whoever turned it off SHALL find it off after another setup too. The words beside the switch and the words in setup SHALL name all that goes out. It SHALL go to the plan that the person picked and to no other: while that one cannot run, the part waits and says so. A press on this part alone SHALL read nothing while its switch is off. In every other case the log holds what is certain by itself, and nothing on the page says that more could be found.

#### Scenario: Somebody who had Dusk before
- **WHEN** a person who picked a plan long ago gets the version with this part
- **THEN** no message goes to the plan for it until they turn the switch on

#### Scenario: A new install
- **WHEN** a person presses "Tidy with Codex" in setup, below the sentence that names the messages of the last 30 days, and finishes setup
- **THEN** the switch is on

#### Scenario: The plan is out of room
- **WHEN** the picked plan has no room left and tidying goes on with another one
- **THEN** no message goes to that other one for the log, and the part says that it waits for the picked plan

### Requirement: Messages Stay Private
No message of the log SHALL stand in an alert. None SHALL stand in a request to a plan, except in the question what the messages of a conversation are about.

#### Scenario: A plan sorts the work
- **WHEN** a plan is asked to sort the workstreams
- **THEN** the request holds no line of the log
