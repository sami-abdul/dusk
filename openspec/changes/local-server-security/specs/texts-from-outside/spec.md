## ADDED Requirements

### Requirement: One message never takes the page away

The page draws texts that other people and their agents wrote. An error in the drawing of one message SHALL stay inside that message, which then SHALL show as it was written, and everything around it SHALL stay in use. A text SHALL show as it was written from the start when its marks stand deeper in each other than anybody writes them, when it is as long as a log, or when reading its marks would keep the page busy for longer than a moment. The text alone SHALL decide that, so it shows the same way on every device and each time. Of the files a message names, a hundred at most SHALL open as cards, and the others SHALL stay in their line of text. When an open card fails, the page SHALL say so in its place and leave the list in use, and on a phone the way back to it. When a whole view fails, the page SHALL say so there and leave the other views to open.

#### Scenario: Marks thousands deep

- **WHEN** a message holds quotes or lists that stand thousands deep in each other
- **THEN** it shows as it was written
- **AND** the person can open, answer and dismiss every card as before, also after a reload

#### Scenario: A whole log

- **WHEN** the person opens the whole text of a message with half a million characters
- **THEN** it shows as it was written, and the page answers again within a moment

#### Scenario: Marks that take too long to read

- **WHEN** a message is no longer than others, but reading its marks would hold up the page for seconds or minutes
- **THEN** it shows as it was written, about a second later at most

#### Scenario: A card that cannot be drawn

- **WHEN** something in the open card ends its drawing in an error
- **THEN** its place says so, and the list and every other card stay in use
- **AND** on a phone, where the card covers the list, there is still a way back to it

#### Scenario: An ordinary message

- **WHEN** a message holds lists in lists, quotes in quotes, tables, dividers and code as people and agents write them
- **THEN** it is drawn as before

### Requirement: One text never holds up the server

The server reads texts that other people, their agents and linked machines wrote, and it answers nobody else while it reads. A message SHALL be shortened where it comes in: it keeps its first 10,000 and its last 13,500 characters, at most 200 blanks in a row and at most 8,192 characters of one word. A name, a title and the words of an alert SHALL keep as much as a person reads of them. A chat or a mail SHALL say when a part of it is missing. Each rule SHALL read what is kept in a time that grows no faster than the text, whatever it is made of, and SHALL read a question once, however many others it is compared with. An ordinary text SHALL stay word for word.

#### Scenario: A message of several megabytes

- **WHEN** an agent ends a message of several megabytes with a question
- **THEN** its card shows the question, and the person can answer it
- **AND** the other cards and pages go on meanwhile

#### Scenario: A mail made of one character

- **WHEN** a mail, a chat, a note or a name repeats one character or one mark thousands of times
- **THEN** it is listed like any other, and the inbox is read as fast as before

#### Scenario: A hundred open questions

- **WHEN** a thread holds a hundred open questions, or a chat goes on for thousands of messages
- **THEN** each question is still compared with the others, and is read once for that

#### Scenario: An ordinary long message

- **WHEN** a message has no more than 24,000 characters, and holds blanks and links as people write them
- **THEN** every character of it stays

### Requirement: One broken value costs only itself

Dusk reads dates and numbers that other programs keep in their files. A date that no calendar has, a date more than a day ahead on something that already came, and a number that is too large to hold SHALL count as missing. The message, the chat or the note around it SHALL still be read, and so SHALL everything next to it. When the reading of one T3 thread fails, whatever the reason, the other threads SHALL be read as always. What is known of that thread SHALL stay as it is, and the inbox SHALL say that some threads were read only in part.

#### Scenario: A date in WhatsApp that no calendar has

- **WHEN** one message or one chat in WhatsApp's file has such a date
- **THEN** every chat that the person chose is still listed
- **AND** a later message is still the newest of its chat
- **AND** the chat goes by its own date, or by the newest date in it that can be read

#### Scenario: No date in WhatsApp's file can be read

- **WHEN** neither a chat nor a message in it has a date that can be read
- **THEN** Dusk says that the chats cannot be read, and does not show an empty list

#### Scenario: A mail without a time

- **WHEN** the note on a shared mailbox gives one mail a time that is none
- **THEN** that mail and the others of its conversation are still listed
- **AND** it keeps its place between them, so a later answer closes it and an earlier one does not

#### Scenario: A message dated years ahead

- **WHEN** a conversation was stored with a time that is still to come
- **THEN** the next message in it still comes in

#### Scenario: A thread on this computer that cannot be read

- **WHEN** something in one thread makes the reading of it fail
- **THEN** the questions in all other threads are listed as always
- **AND** the open cards of that thread stay, and the inbox says that some threads were read only in part
- **AND** an answer to one of them is not sent, and the page says to answer in T3

#### Scenario: A message on a linked machine that cannot be read

- **WHEN** an agent on a linked machine writes a message on which a rule fails
- **THEN** the connection to that machine stays, and its other threads are listed as always
- **AND** no question of that thread closes or opens again because of it
- **AND** until the person writes there, the inbox says that some threads were read only in part
- **AND** a bare yes to an earlier question of that thread is not sent, because the message may ask something else
