# comms-screen Specification

## Purpose
What the Comms screen shows on every size of screen: the people, their conversations, the reply box and the part about each person.

## Requirements

### Requirement: Comms Names Only Tools That Can Be Connected
While no account that brings messages is connected, Comms SHALL name the tools that can be connected on the computer Dusk runs on, and no others. It SHALL take them, and whether one is connected, from the list that setup and Settings show. When a Mac does not say how WhatsApp stands, Comms SHALL claim neither. When Dusk cannot read an account that was connected, Comms SHALL name it, say that its messages do not show up, name the accounts that work, and lead to what to do. It SHALL look again by itself until it can.

#### Scenario: A Linux computer without a Microsoft app
- **WHEN** nobody wrote yet, no account is connected, and Dusk runs on Linux without a Microsoft app
- **THEN** Comms says "Connect Slack or Missive, and their messages show up here. Nothing is sent without you."

#### Scenario: A Mac
- **WHEN** the same Dusk runs on a Mac
- **THEN** the sentence names WhatsApp too

#### Scenario: WhatsApp is not finished
- **WHEN** a person pressed Connect for WhatsApp and left before macOS gave the permission
- **THEN** Comms still offers to connect an account, and does not say that one is connected

#### Scenario: The sign-in to Slack ran out
- **WHEN** nobody wrote yet and Slack was connected until its sign-in ran out
- **THEN** Comms says "Dusk cannot read Slack right now, so its messages do not show up here."
- **AND** its button "See what to do" opens the list of tools

#### Scenario: macOS lets Dusk in again
- **WHEN** Comms says that Dusk cannot read WhatsApp, and the person allows it on the Mac
- **THEN** the sentence goes within a few seconds, without a reload

#### Scenario: One account works and another does not
- **WHEN** Missive is connected and the last read of Slack failed
- **THEN** Comms says that Dusk cannot read Slack right now and that Missive is connected

#### Scenario: The last check of Slack failed
- **WHEN** Slack is connected and its last check ran into a timeout
- **THEN** Comms says that the account is connected, not that one is missing

### Requirement: One Row Per Person
Comms SHALL list one row per person and workspace, as the settings file has them, over all channels, and under each group that one of their conversations stands in. The row SHALL have initials, name, the last line of the conversation, who has the next move and since when. A line the operator wrote SHALL start with "You:". The list SHALL offer search, a channel and group filter, and sorting by newest or by longest wait. With one channel picked, a tab SHALL list only the people for whom it is true on that channel.

#### Scenario: One person on two channels
- **WHEN** a person wrote on WhatsApp and by email in one workspace
- **THEN** the list shows one row for them, and their conversation offers both channels

#### Scenario: Answered from here
- **WHEN** the operator answered someone from here and nothing else waits with them
- **THEN** they stay under "All" with that answer as their last line and its time, until the operator puts the conversation away

#### Scenario: A tab with one channel picked
- **WHEN** "Drafts" is open, "Email" is picked, and the only draft for a person who also writes by email is for WhatsApp
- **THEN** the list does not show them

#### Scenario: Search without a hit
- **WHEN** the search matches nobody
- **THEN** the list says so and offers to clear the search

### Requirement: Counts Agree
The counts on "Waiting on you", "Drafts" and "All" SHALL be numbers of people, and the Comms badge SHALL equal the count on "Waiting on you" for the same group filter. Search and the channel filter SHALL NOT change these counts.

#### Scenario: One person waits twice
- **WHEN** one person has an unanswered message on two channels
- **THEN** the tab and the badge both count one

### Requirement: The Open Conversation Never Changes By Itself
The conversation the operator opened SHALL stay open while data arrives. When it closes or disappears, the pane SHALL say so and offer the next person instead of opening another conversation.

#### Scenario: Closed on another device
- **WHEN** the open conversation is archived elsewhere
- **THEN** the pane says that it closed, and no other conversation opens until the operator picks one

### Requirement: Walk Through People
The conversation SHALL show its place in the list, and buttons and the `J` and `K` keys SHALL open the next and previous person. The keys SHALL do nothing while the operator types.

#### Scenario: Next person by key
- **WHEN** the second of five people is open and the operator presses `J` outside a text field
- **THEN** the third person opens and the place reads "3 of 5"

### Requirement: How Things Stand
Each conversation SHALL carry one line that says who wrote last, when, and whether an answer is due. Channel tabs SHALL appear only for more than one channel. A draft confirmed as sent SHALL count as the answer when it was written after the last message and that is the person's only conversation on its channel. A reply that went out from here SHALL stand in its conversation until the account reports it, also after a reload.

#### Scenario: Unanswered message
- **WHEN** the person wrote last and waits on the operator
- **THEN** the line names them, the time, and that they have no answer yet

#### Scenario: Answered with a draft
- **WHEN** the operator confirms the draft that answers the last message, and the log does not show the answer yet
- **THEN** the person no longer waits on the operator, in the list, in the line and in the badge

#### Scenario: They wrote while the draft waited
- **WHEN** the person wrote after the draft was written, and the operator confirms that draft
- **THEN** the person still waits on the operator, and the line says that the operator wrote since

#### Scenario: Answered from a linked account
- **WHEN** a reply went out from here and the page is reloaded before the account was read again
- **THEN** the reply stands in the conversation, and the line says when the operator answered

### Requirement: Long Conversations
A conversation SHALL open at its newest message. Older messages SHALL join while the operator reads up, without moving the text in view. When a message arrives while the operator reads higher up, a "New messages" button SHALL appear and the view SHALL stay where it is.

#### Scenario: Message arrives while reading up
- **WHEN** a message arrives and the view is not at the end
- **THEN** the text in view stays in place and "New messages" leads to the end

### Requirement: The Composer Says What Will Happen
Below every conversation the composer SHALL say in one line what will happen and as whom: an agent's draft to copy and confirm, a reply sent from a linked account, a reply that opens WhatsApp, or that the conversation can only be read here. Typed text SHALL survive a switch to another person and a reload.

#### Scenario: Agent's draft
- **WHEN** a conversation has a pending draft
- **THEN** its text can be read and changed in the composer under the messages it answers, sent back to the agent with a note, copied, and confirmed with the slider

#### Scenario: Read only
- **WHEN** no account can answer in this conversation
- **THEN** the composer says where to answer and shows no text field

### Requirement: Nothing Twice And Nothing Unseen
A confirmation or a reply SHALL name the exact text the operator saw. A reply SHALL be locked from the moment it leaves. When its outcome is unknown, it SHALL stay locked with its text, across a reload and in every tab of the browser, until the server says what became of it, the operator says whether it arrived or its words stand in the conversation. Text of a reply that can no longer go out SHALL stay in view until the operator uses, copies or drops it, and so SHALL changes to a draft that closed elsewhere, for as long as the page stays open. A draft that was copied, by the button or by hand, or slid, and closes meanwhile, SHALL stay in the composer until the operator says whether it was sent, so that a newer one never counts as sent in its place. Until then its person SHALL stay under "Drafts" and "All" in one row, marked with the question, Archive SHALL leave the drafts that wait behind it, and the page SHALL NOT reload by itself. It goes without a question when it was confirmed elsewhere or T3 no longer holds it.

#### Scenario: Delivery unknown
- **WHEN** the service ends a reply with an answer that leaves its delivery open
- **THEN** the reply cannot be sent again until the operator says that it did not arrive

#### Scenario: The operator finds the reply there
- **WHEN** the operator looked in the channel and says that a locked reply arrived
- **THEN** it counts as an answer from here, at the time it went out, and the person stays under "All"

#### Scenario: The page is reloaded while a reply is on its way
- **WHEN** the operator reloads the page before the answer to a send came back
- **THEN** the reply is locked with its text until the server says whether it has it, and it goes out once or not at all

#### Scenario: Answered elsewhere while typing
- **WHEN** the operator typed a reply and answered in the channel itself before sending it
- **THEN** the typed text stays above the composer with a way to copy it and a way to drop it

#### Scenario: A draft closes while it is changed
- **WHEN** the operator changed a draft, it closes elsewhere, and the conversation can still be answered from here
- **THEN** the changed text stays above the composer, and one press puts it into the field before the words that stand there already

#### Scenario: A draft closes after it was copied
- **WHEN** the operator copied a draft, and the agent writes a newer one or finishes before the operator slid
- **THEN** the copied draft stays in the composer and asks whether it was sent, and the newer one opens after the answer, also when a card, a link or the panel leads to it

#### Scenario: Somebody else is opened before the answer
- **WHEN** a copied draft closed, nothing else waits with that person, and the operator opens somebody else
- **THEN** the person stays on the list, marked "Sent?", and opening them asks the question again

#### Scenario: A person with a single name
- **WHEN** a copied draft for "Dana" closes, and the newer one in the same thread is for "Dana" too
- **THEN** one row has that name, and the newer draft opens after the answer

#### Scenario: The app was updated before the answer
- **WHEN** a part of the page does not load after an update while a copied draft is in the composer
- **THEN** the page stays as it is, and that part offers the reload

#### Scenario: Archive before the answer
- **WHEN** the operator archives a conversation in which a closed draft asks and a newer one waits
- **THEN** the messages are put away, the closed draft still asks, and the newer one is still there to be read

#### Scenario: A draft closes while its confirmation is on the way
- **WHEN** a sync closes the draft that was just slid, and the server asks about something that came after it
- **THEN** the question stands with that draft, and the answer confirms that draft

### Requirement: Copy Asks First
Before a draft goes to the clipboard, the screen SHALL ask when something came after the draft in its thread, with the same question a confirmation asks. When that cannot be read, Copy SHALL work and say so.

#### Scenario: Newer draft
- **WHEN** the operator presses Copy and a newer draft for the same person and channel exists
- **THEN** nothing is copied and the question names the newer draft

### Requirement: The Note Names The Draft
After a confirmation the note SHALL quote the start of the draft, or the words that went to the agent when the server gives them. After a request for changes it SHALL say that the agent has the note, and that the new draft shows up here.

#### Scenario: Two drafts for one person
- **WHEN** the operator confirms one of two drafts for the same person
- **THEN** the note tells which one it was

### Requirement: Send And Next
After a confirmed send the screen SHALL open the next person who waits when the operator chose so. It SHALL NOT move before the server confirmed, and it SHALL stay on an error or an unknown outcome.

#### Scenario: Send fails
- **WHEN** the operator chose to go on and the send fails
- **THEN** the same person and text stay on screen

### Requirement: About The Person
The panel SHALL show who has the next move and since when, key facts, what waits on each side, the draft, the last and next call, and linked work, each one press away. A point SHALL lead to the message it came from. An empty part SHALL say so in one sentence, and a failed read SHALL offer another try without hiding what the page knows.

#### Scenario: Jump to a point
- **WHEN** the operator presses a point under "Waits on you"
- **THEN** its conversation opens with that message in view and marked

### Requirement: Folding By Width
From 1280 pixels the three columns SHALL stand side by side. Below that the panel SHALL open over the page from a button. On a phone one column SHALL show at a time, the panel SHALL come up as a sheet, the composer SHALL stay above the keyboard, and the back gesture SHALL close one layer at a time and never leave the app from a conversation or the panel. Where a finger works the screen, every target SHALL be at least 44 pixels high.

#### Scenario: Back from the panel
- **WHEN** the panel is open on a phone and the operator goes back
- **THEN** the panel closes and the conversation is still open

#### Scenario: A phone on its side
- **WHEN** a phone lies on its side with a draft open
- **THEN** the whole composer and the newest message are in view, and with the keyboard up the field still is

#### Scenario: The panel by keyboard
- **WHEN** someone opens the folded panel with the keyboard and closes it with Escape
- **THEN** the focus is back on the button that opened it

### Requirement: Every State Has Words
Comms SHALL say what is true and what to do next while it loads, when no account is connected, when nobody waits, when a read failed and when the page is offline.

#### Scenario: No account connected
- **WHEN** no conversation is stored and no account that brings conversations is connected
- **THEN** the screen says so and one press leads to connecting one

#### Scenario: The server does not answer
- **WHEN** the page has no connection to the server
- **THEN** the line on top of the app says so with the time of what is shown, nothing can be sent, and what was typed stays
