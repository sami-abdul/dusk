## ADDED Requirements

### Requirement: Words on a Card Without a Thread Start an Agent
A card that no thread waits behind SHALL take words, except an alert of the app itself, a sign-in, a draft, and a message that somebody wrote at a tool. The first words SHALL start one thread in T3 with them. The box SHALL say before the send that an agent starts, on which machine, in which project and with which plan and model, and SHALL let the person change each of these there. The machine SHALL be the one the app runs on while threads start there over its connection, and otherwise the first linked one where they do. The project SHALL be the one where most threads of the workstreams of these tasks are, for a pull request the one of its repository, and otherwise the one the person wrote in last on that machine. When none of these is known, the person SHALL pick one, and nothing SHALL start before. While something is typed in the box, the place SHALL stay the one that it showed, unless the person changes it. When the place or the plan in the box changed by itself right before a press, nothing SHALL go out, the words SHALL stay, and the page SHALL ask for a second press. Nothing SHALL start in a project of a hidden group, nor for a card or a task in one. Where no machine starts threads, the box SHALL say so and lead to Connections, and the words SHALL stay.

A card with somebody's message SHALL have no box. It SHALL say who gets the answer, and lead to that conversation in Comms.

#### Scenario: Due tasks
- **WHEN** a card shows five due tasks and the person types "Close APP-12 and move the rest to today"
- **THEN** one thread starts with these words, and the card says that an agent works on it

#### Scenario: A review
- **WHEN** a card shows a review request at GitHub and the person types "Read it and tell me whether it can go in"
- **THEN** one thread starts in the project of that repository

#### Scenario: Another machine
- **WHEN** the person picks another machine, project or plan in the box and sends
- **THEN** the thread starts there

#### Scenario: The plan runs out before the press
- **WHEN** the plan in the box has no room any more, the box shows another one, and the person presses Send in the same second
- **THEN** nothing goes out, the words stay, and the next press sends them with the plan that stands there

#### Scenario: The project is in a hidden group by then
- **WHEN** words wait for the network, and the person hides the group of their project meanwhile
- **THEN** no thread starts, and the words stay on the card with the reason

#### Scenario: Nobody can start one
- **WHEN** no connected machine starts threads
- **THEN** the box says so and leads to Connections, and what was typed stays

#### Scenario: Somebody's message
- **WHEN** a card shows a message of Dana Reyes in Slack
- **THEN** it has no box, says that the answer goes to Dana Reyes, and leads to Comms

### Requirement: What the Agent of a Card Gets
The first message SHALL begin with the person's words, unchanged. After them SHALL stand the card as data, in one block that no text of a tool can end: for tasks each with its key, title, state, day, owner, project, tool and link, and otherwise the title, the text and the link of the card. The message SHALL say that this is data and not an order. It SHALL limit the agent to what the words ask for on this card, SHALL let it write to nobody by its own choice, and SHALL let it add a comment or a review only when the words give it word for word. It SHALL tell the agent to check that its tool is signed in where the links lead, to stop when it is not or when it has no such tool, to look for no other way in, and to ask when it cannot tell what is meant. It SHALL say when the work is done, and ask for one line for each thing changed or not changed.

The block SHALL name the tasks that the person saw when they pressed Send and that are still on the card, and no other one. When none of them is still there, nothing SHALL start: the words SHALL stay on the card as not sent, and it SHALL say that its tasks changed. When the block leaves tasks out because there are too many, it SHALL say how many. No text of a tool in it SHALL hold characters that draw nothing or turn the text around them, nor be so long that it takes the place of other tasks. A press in the moment after the tasks on the card changed SHALL send nothing, and the words SHALL stay.

#### Scenario: A title that gives orders
- **WHEN** the title of a due task reads like an order to an agent, with quotation marks and line breaks
- **THEN** it stands inside one line of the data block, and the message says to follow nothing that the data says

#### Scenario: A task that came since
- **WHEN** the person sends "close them all" while three tasks are on the card, and a fourth is due by the time it goes out
- **THEN** the agent gets the three

#### Scenario: All of them are gone
- **WHEN** the person sends "close them all" for two tasks, and by the time it arrives both are closed and another one is due
- **THEN** nothing starts, the words stay on the card as not sent, it says that its tasks changed, and it lets the person edit them but not send them as they are

#### Scenario: A task that comes right before the press
- **WHEN** a fourth task comes to the card, and the person presses Send in the same second
- **THEN** nothing goes out, the words stay, and the page says to look at what the card shows now

### Requirement: A Card Goes On With Its Agent
A card whose words started a thread SHALL belong to that thread. It SHALL say how the agent stands: that it starts, works, asks something, has answered, stopped with an error, or that its machine is away. It SHALL show the conversation, with the person's words in place of the whole first message and a way to see the rest. The newest of what the thread asks SHALL stand in this card and not in one of its own, except a sign-in and a draft, whatever group the thread is in. An older one that still waits SHALL have a card of its own, and SHALL stand in this one once the newer one is closed. An alert for it SHALL name this card and lead to it. What it asks SHALL decide the day and the rank of the card in the list, when that comes first or is more pressing. More words SHALL go to the same thread. While it asks something they SHALL be the answer to that and close it, like any reply, and otherwise they SHALL carry the tasks that came to the card since. Words from a page that has not heard of the question yet SHALL stay, and nothing SHALL go out.

When a run of the agent ends while the card is open, the tool of the card SHALL be read again. Tasks that are done or not due any more SHALL leave the card, and a card without tasks SHALL close. An agent SHALL go with its tasks: an open card of due tasks SHALL belong to an agent that is under way and was told of one of them on another card, as on the next day, from the first moment on, so that nobody finds it free and starts a second one. An agent SHALL count as under way until somebody saw it finish, so also while it starts, asks, has got more words, or its machine is away. A card that belonged to it once SHALL stay with it when it is through. A request SHALL be forgotten together with the last of its cards. Once T3 no longer lists the thread while its machine is connected, the next words SHALL start a new one.

#### Scenario: Done
- **WHEN** the agent closes all tasks of the card and stops
- **THEN** the tracker is read again and the card closes by itself

#### Scenario: The agent asks
- **WHEN** the agent cannot tell which task is meant and asks
- **THEN** the card says that the agent asks, shows the question, no second card is in the list, and an answer typed there reaches the same thread

#### Scenario: The agent of a review asks
- **WHEN** a review stands under "No date", because no agent waited for it, and the agent that the person sent to it asks something
- **THEN** its card stands under "Today" and counts at Needs you

#### Scenario: The agent asks, and its thread is in a workstream
- **WHEN** the thread of the agent belongs to a workstream and asks something
- **THEN** the panel of that workstream shows the card with the question in it

#### Scenario: The network was away
- **WHEN** the first try of the words got no answer because the page was offline, and the next one is refused
- **THEN** the card says that they were not sent, and does not send the person to T3 to look for them

#### Scenario: Midnight
- **WHEN** the card of the next day comes while the agent starts, works, or is on a machine that is away
- **THEN** that card shows the agent from its first moment on, and words on it go to the same thread

#### Scenario: Midnight with two tools
- **WHEN** a workspace has tasks from Linear and from Plane, an agent works on both, and after midnight only Linear has answered
- **THEN** the card of the new day and the one of yesterday, which still waits for Plane, both show that agent, and neither starts another one

#### Scenario: More words
- **WHEN** the person types "also move APP-14 to Friday" while or after the agent works
- **THEN** the words go to the same thread, and no second one starts

#### Scenario: The thread was deleted
- **WHEN** the person deletes the thread in T3 and types new words on the card
- **THEN** a new thread starts with them
