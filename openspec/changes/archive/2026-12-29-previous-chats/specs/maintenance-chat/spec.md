## MODIFIED Requirements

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

## ADDED Requirements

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
