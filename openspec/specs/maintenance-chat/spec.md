# maintenance-chat Specification

## Purpose
Where the person talks to the maintenance agent, what they see of its work, and what it remembers.

## Requirements

### Requirement: The Chat Is One Press Away
A button with a speech bubble SHALL stand in the row of "Tidy now" on every page. Where the page has no sidebar, as on a phone, it SHALL be an icon among those at the top. It SHALL give its name, "Maintenance agent", to a pointer that rests on it, to the keyboard and to a screen reader. The key T SHALL open the chat while no field has the focus, or take the caret back into its box when it is open, and Search SHALL list it. When an answer comes to words from this page while the chat is closed, the button SHALL show a dot, and a notice SHALL say in one line what came of them and lead back.

#### Scenario: Press the button
- **WHEN** the person presses the button with the speech bubble
- **THEN** the chat opens at the right, and the caret stands in its box

#### Scenario: An answer comes while it is closed
- **WHEN** the person closes the chat while the agent reads, and the answer comes
- **THEN** a notice names the first thing that was done and how many more there are, and the button shows a dot until the chat is opened

### Requirement: The Chat Lies Beside the Work
On a computer the chat SHALL lie over the right part of the page, about 400 pixels wide, and the rest of the page SHALL stay in use. It SHALL stay open while the person goes to another page or opens another card. Escape SHALL close it and give the focus back. A button in it that goes away with its press SHALL leave the focus in the chat. After a reload it SHALL be open as it was, without taking the focus. The line that says that Dusk is away SHALL cover no part of it. Where the panel of a workstream lies over the page, the chat SHALL take its place and give it back on closing, and it SHALL close when the person wants to read or write something in that panel. A notice of a new card SHALL stand next to it where the window has room for both. On a phone it SHALL fill the screen above the keyboard, and the back gesture SHALL close it. A card under it SHALL count as not on the screen.

#### Scenario: Another page
- **WHEN** the chat is open and the person goes from Needs you to Workstreams
- **THEN** the chat stays as it is, with the conversation and what was typed

#### Scenario: The panel of a workstream
- **WHEN** the person presses "Add context" in the menu of a workstream while the chat is open
- **THEN** the chat closes, and the caret stands in the field for the context

#### Scenario: Escape
- **WHEN** the caret stands in the box and the person presses Escape
- **THEN** the chat closes, and what was typed is there the next time

### Requirement: The Box Says What the Words Are About
The box SHALL name the card, the workstream or the group that is open on the page, with a cross that takes it away. Once something is typed the name SHALL stay, whatever opens on the page meanwhile, and the person SHALL be able to change it to what is open now. The message SHALL be about what the box names at that moment, and SHALL show it in the conversation.

#### Scenario: Another card opens by itself
- **WHEN** the person has typed half a sentence about a card, and that card closes and the next one opens
- **THEN** the box still names the first card

#### Scenario: Take it away
- **WHEN** the person presses the cross
- **THEN** the message is about nothing in particular, until something else is opened

### Requirement: Tell the Agent About One Thing
Each card SHALL have "Tell the maintenance agent" at its head, and behind More on a phone. So SHALL the menu of each workstream, of each group, and of each repository and project in the panel of a workstream, also when a right click opens that menu. It SHALL open the chat with that thing in the box. The box SHALL keep it until the message is sent, the cross is pressed or the chat is opened again with nothing typed.

#### Scenario: A project that belongs elsewhere
- **WHEN** the person opens the menu of a project in a workstream and presses "Tell the maintenance agent"
- **THEN** the chat opens, the box names the project, and the caret stands in it

#### Scenario: Right click
- **WHEN** the person presses the right mouse button on a row of Workstreams and picks "Tell the maintenance agent"
- **THEN** the chat opens and the box names that workstream

### Requirement: Each Thing That Was Done Can Be Taken Back
An answer SHALL list each thing that was done as a line with "Undo", and with two or more a button SHALL take all of them back. A line that was taken back SHALL say so. One that cannot be taken back SHALL say why. The page behind the chat SHALL show each thing that was done, and each that was taken back, in the same moment and without a reload.

#### Scenario: One of three
- **WHEN** the agent did three things and the person presses "Undo" on the second
- **THEN** that line says that it was taken back, and the other two keep "Undo"

#### Scenario: The list beside the chat
- **WHEN** the agent merges a workstream into another one while the list of both stands beside the chat
- **THEN** the list shows one row in place of the two, and "Undo" brings the second one back

### Requirement: An Answer Shows How Far It Is
From the moment the words are sent the conversation SHALL show that they are read. A question back SHALL have a button for each answer, and own words SHALL do as well. An agent that was started in T3 SHALL be a line with its state that opens its card. When no answer comes, the conversation SHALL say why and offer to ask again.

#### Scenario: A question back
- **WHEN** the agent asks which of two workstreams is meant
- **THEN** one press on a button answers, and the buttons take no second press

#### Scenario: No answer
- **WHEN** the plan does not answer
- **THEN** the conversation says so, says that nothing was changed, and has a button that asks again

### Requirement: Nothing Typed Is Lost
What is typed right after the press that opens the chat SHALL be in its box, and what stands in the box SHALL survive closing the chat, going to another page and a reload. A message that gets no answer from Dusk SHALL wait in the conversation, say why, and go out by itself when Dusk answers again, as a reply to a card does. Messages that wait SHALL go out in the order in which they were written, also after a reload. One that Dusk refuses SHALL stay as not sent with the reason, and with a way to send it again. Both SHALL have a way to change and to remove them, and a removal SHALL have "Undo". A second try SHALL never do anything twice.

#### Scenario: Dusk does not answer
- **WHEN** the person sends two messages while Dusk cannot be reached
- **THEN** both wait in the conversation with "Edit" and "Remove", and go out one after the other when Dusk answers again

#### Scenario: Dusk refuses
- **WHEN** Dusk answers that it does not take a message
- **THEN** the message stays in the conversation as not sent, with that reason, "Send again", "Edit" and "Remove"

### Requirement: One Conversation on Every Device
One chat SHALL be the open one, the same on every device, and every open page SHALL show a change on another device within two seconds. "New chat" SHALL begin a new one everywhere and SHALL delete nothing. What was done SHALL stay done and in Recent activity. An empty chat SHALL NOT be kept. What is under way in a chat SHALL go on there, whichever chat is open, and one message SHALL be read after the other over all chats. The plan SHALL get the talk of the same chat and nothing of the others.

#### Scenario: Two devices
- **WHEN** the person writes on the phone while the chat is open on the computer
- **THEN** the words and the answer appear on both

#### Scenario: A new chat while the agent reads
- **WHEN** the person presses "New chat" while an answer is under way
- **THEN** the new chat is empty, the answer comes in the chat before, and a notice tells of it and leads there

#### Scenario: Dusk stops in the middle
- **WHEN** Dusk stops while an answer is under way in a chat that is not open, and starts again
- **THEN** that answer goes on in its own chat

### Requirement: The Chat Says Who Answers
The head of the chat SHALL name the plan that answers, and a press on it SHALL open the choice of the plan in Settings. Without a plan the chat SHALL say that one has to be picked first, and lead there.

#### Scenario: No plan is picked
- **WHEN** the person opens the chat and no plan is picked for tidying
- **THEN** it says so in place of the box, and its button opens Settings at the plans

### Requirement: An Empty Chat Shows What It Can Do
An empty chat SHALL say "Tell me what is wrong or what you want changed." and SHALL offer up to three examples made from the person's own list. A press on one SHALL put it into the box and SHALL NOT send it.

#### Scenario: Press an example
- **WHEN** the person presses the example "Move Agents to Security"
- **THEN** the words stand in the box, and nothing happens until the person sends them

### Requirement: What the Agent Remembers Can Be Changed
Settings SHALL list under Tidying, as "What your plan knows about your work", each sentence that the agent keeps, word for word. The person SHALL be able to change and to remove each, to take a removal back, and to add one.

#### Scenario: Remove a sentence
- **WHEN** the person removes a sentence and presses "Undo" in the notice
- **THEN** the sentence stands in the list again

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

### Requirement: Previous Chats Open From a List
While there are other chats, a button with a clock SHALL stand in the head of the chat, also over an empty one. It SHALL show them in place of the talk, the one that something was said in last first: the first words in one line, when something was last said, and whether a question waits for the person, an answer is under way or words were not sent. First words that could name something of a hidden group SHALL be left out until that group shows again. A press SHALL open a chat on every device as it was, with its lines and Undo, its question with its buttons and its agents, and the person SHALL be able to go on with it. The one that was open SHALL go to the list. The arrow back, Escape and the back gesture of a phone SHALL lead to the open chat. With 2,000 chats the panel, the list and each new word SHALL stay as quick as with one.

#### Scenario: Back to an earlier chat
- **WHEN** the person presses "New chat", then "Previous chats" and the row of the chat before
- **THEN** that chat stands there as it was, and "Undo" on a line of it takes the change back

### Requirement: Words Stay in the Chat They Were Written In
Words SHALL go into the chat that they were written in and into no other, also when another one is open by the time they are sent or arrive, after a reload, and from a second window or device. The page SHALL say so when they go to a chat that is not the open one. A yes, pressed or typed, SHALL answer the question of its own chat alone, and a typed one SHALL count only for the question that it was typed under, also when another one waits in the same chat by then. Nothing but a typed letter SHALL give the box another question. Words SHALL close the open question of their own chat and of no other. When that chat was deleted, the words SHALL stay as not sent and say why. What the person has in the box SHALL come along when they open another chat themselves, into the one that they pressed and no other. A bare yes or no SHALL NOT come along. Words that a page from before the update left unsent name no chat: they SHALL stand as not sent, with that reason, until the person sends them again.

#### Scenario: Two chats ask
- **WHEN** the person writes "yes" in one chat while Dusk is away, and another chat that asks too is opened on a second device
- **THEN** the yes answers the question that stood over it, and the other question stays open

#### Scenario: Back to the same chat
- **WHEN** the person types "yes" under a question, and by the time they press Enter that question is closed and another one waits there
- **THEN** nothing is done, the other question stays open, and the words stand as not sent with the reason

#### Scenario: The chat is gone
- **WHEN** words wait for Dusk and their chat is deleted on another device
- **THEN** they stand as not sent under the open chat with that reason, and can be changed or removed

### Requirement: A Chat Can Be Deleted
Every chat SHALL stay until the person deletes it with the button at the end of its row. It SHALL be gone at once, with "Undo" in the notice, and what is under way in it SHALL be stopped first. When that notice is over, or Dusk stopped in between, its words SHALL be gone for good. What was done SHALL stay done and in Recent activity. An agent that was starting or a change that was under way SHALL be told of in the answer as it came out, also when the chat comes back. Words that a page sends once more SHALL never be carried out a second time, also from a deleted chat. A deleted chat SHALL never begin anew by words that come late, however late, and also when none had reached it before. Only "Undo" SHALL bring it back.

#### Scenario: Undo
- **WHEN** the person deletes a chat and presses "Undo" in the notice
- **THEN** the chat stands in the list again with all its words

#### Scenario: Dusk stops in between
- **WHEN** a chat was deleted and Dusk is started anew
- **THEN** none of its words is in the store any more
