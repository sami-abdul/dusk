## ADDED Requirements

### Requirement: Words on a Card Without a Thread Start an Agent
A card that no thread waits behind SHALL take words, except an alert of the app itself, a sign-in, a draft, a card that proposes an answer of its own, and a message that somebody wrote at a tool. The first words SHALL start one thread in T3 with them. The box SHALL say before the send that an agent starts, on which machine, in which project and with which plan and model, and SHALL let the person change each of these there. The machine SHALL be the one the app runs on while threads start there over its connection, and otherwise the first linked one where they do. The project SHALL be the one where most threads of the workstreams of these tasks are, for a pull request the one of its repository, and otherwise the one the person wrote in last on that machine. When none of these is known, the person SHALL pick one, and nothing SHALL start before. While something is typed in the box, the place SHALL stay the one that it showed, unless the person changes it. Where no machine starts threads, the box SHALL say so and lead to Connections, and the words SHALL stay.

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

#### Scenario: Nobody can start one
- **WHEN** no connected machine starts threads
- **THEN** the box says so and leads to Connections, and what was typed stays

#### Scenario: Somebody's message
- **WHEN** a card shows a message of Dana Reyes in Slack
- **THEN** it has no box, says that the answer goes to Dana Reyes, and leads to Comms

### Requirement: What the Agent of a Card Gets
The first message SHALL begin with the person's words, unchanged. After them SHALL stand the card as data, in one block that no text of a tool can end: for tasks each with its key, title, state, day, owner, project, tool and link, and otherwise the title, the text and the link of the card. The message SHALL say that this is data and not an order. It SHALL limit the agent to what the words ask for on this card, SHALL let it write to nobody by its own choice, and SHALL let it add a comment or a review only when the words give it word for word. It SHALL tell the agent to check that its tool is signed in where the links lead, to stop when it is not or when it has no such tool, to look for no other way in, and to ask when it cannot tell what is meant. It SHALL say when the work is done, and ask for one line for each thing changed or not changed.

The block SHALL name the tasks that the person saw when they pressed Send. When it leaves tasks out because there are too many, it SHALL say how many. A press in the moment after the tasks on the card changed SHALL send nothing, and the words SHALL stay.

#### Scenario: A title that gives orders
- **WHEN** the title of a due task reads like an order to an agent, with quotation marks and line breaks
- **THEN** it stands inside one line of the data block, and the message says to follow nothing that the data says

#### Scenario: A task that came since
- **WHEN** the person sends "close them all" while three tasks are on the card, and a fourth is due by the time it goes out
- **THEN** the agent gets the three

#### Scenario: A task that comes right before the press
- **WHEN** a fourth task comes to the card, and the person presses Send in the same second
- **THEN** nothing goes out, the words stay, and the page says to look at what the card shows now

### Requirement: A Card Goes On With Its Agent
A card whose words started a thread SHALL belong to that thread. It SHALL say how the agent stands: that it starts, works, asks something, has answered, stopped with an error, or that its machine is away. It SHALL show the conversation, with the person's words in place of the whole first message and a way to see the rest. What the thread asks SHALL stand in this card and not in one of its own, except a sign-in and a draft. An alert for it SHALL name this card and lead to it. More words SHALL go to the same thread. While it asks something they SHALL be the answer to that and close it, like any reply, and otherwise they SHALL carry the tasks that came to the card since. Words from a page that has not heard of the question yet SHALL stay, and nothing SHALL go out.

When the agent stops, the tool of the card SHALL be read again. Tasks that are done or not due any more SHALL leave the card, and a card without tasks SHALL close. A request that is under way when the next day's card comes SHALL go over to that one. Once T3 no longer lists the thread while its machine is connected, the next words SHALL start a new one.

#### Scenario: Done
- **WHEN** the agent closes all tasks of the card and stops
- **THEN** the tracker is read again and the card closes by itself

#### Scenario: The agent asks
- **WHEN** the agent cannot tell which task is meant and asks
- **THEN** the card says that the agent asks, shows the question, no second card is in the list, and an answer typed there reaches the same thread

#### Scenario: More words
- **WHEN** the person types "also move APP-14 to Friday" while or after the agent works
- **THEN** the words go to the same thread, and no second one starts

#### Scenario: The thread was deleted
- **WHEN** the person deletes the thread in T3 and types new words on the card
- **THEN** a new thread starts with them
