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
Every open page SHALL show the same conversation, and SHALL show a change on another device within two seconds. "New conversation" SHALL empty it everywhere. What was done SHALL stay done and in Recent activity.

#### Scenario: Two devices
- **WHEN** the person writes on the phone while the chat is open on the computer
- **THEN** the words and the answer appear on both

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
