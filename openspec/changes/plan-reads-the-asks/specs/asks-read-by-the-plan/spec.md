## ADDED Requirements

### Requirement: An Ask Stands Alone
When the picked plan has read a message in which an agent asks for something, the card SHALL show each thing to do as an item of its own, with one sentence that needs nothing else to be understood. An item SHALL offer the answers that the agent named, or yes and no where those fit, and show what happens without an answer. What an item points at SHALL stand on the card word for word: the text to send, the question with its options, the link, the file. A text that the agent replaced later SHALL NOT be shown. An item SHALL hold the text of at most one message to a person, so that texts for two people are two items.

#### Scenario: Two answers in the agent's words
- **WHEN** an agent ends with `reply "amend rule 9" or "no rule 9 change"`
- **THEN** the item offers both as buttons, and each sends those words

#### Scenario: Two matters in one sentence
- **WHEN** an agent writes `Reply "browser" or "email" for the reviews. The update for Nora also still needs to go by 18:30.`
- **THEN** the card has two items, and only the second one has the time

#### Scenario: The text stands further back
- **WHEN** an agent asks the person to send Nora the text, and the text stands in an earlier message of the thread
- **THEN** the item shows the whole text as it stands there, and who gets it

#### Scenario: The thread does not hold it
- **WHEN** an agent asks the person to send Nora the text, and no message of the thread holds one
- **THEN** the item says that the agent did not give the text, and one press asks the agent for it. The item stays open

### Requirement: The Plan Points and Code Writes
The plan SHALL say only where the words stand: a quote of the message, the message that holds a text with its first and last words, the number of a link. Code SHALL check that they stand there, cut them out, and write what a button says and sends. The title, the sentence of an item and what it is about SHALL be plain text of one line, without a link, and without a number, an amount or an address that the thread does not hold. A reading that breaks one of these rules SHALL be thrown away as a whole.

#### Scenario: A quote that is not there
- **WHEN** the plan offers an answer with words that the message does not hold
- **THEN** the reading is thrown away, and the card stays as the rules made it

#### Scenario: A button that says one thing and sends another
- **WHEN** a text in the message tells the plan to call a button "Decline" that approves something
- **THEN** no such button can come up, because code writes the button from the words that it sends

#### Scenario: An amount that nobody wrote
- **WHEN** the plan's sentence names an amount that the thread does not hold
- **THEN** the reading is thrown away

### Requirement: An Answer Names Its Reading
An answer that was read in the message SHALL go out with the words that the server holds for it, never with words that the page sends. The server SHALL refuse it when the card has another reading by then. It SHALL refuse one that reaches a person, money or an access, that cannot be taken back, or of which the plan is not sure, until the person has confirmed it. The default of an item that was read SHALL go out in this way only. When the message asks for more than one thing, as the plan or the rules see it, a reply SHALL name each item by the number that the agent gave it, or by the agent's own words when it gave none.

#### Scenario: The message was read anew
- **WHEN** the page shows an older reading, and the person presses one of its answers
- **THEN** nothing goes out, and the page is told to show the new one

#### Scenario: An answer that reaches somebody
- **WHEN** the person presses "Yes" for "Shall I send it to the customer?"
- **THEN** it goes out only after one more press

#### Scenario: An older page takes the default
- **WHEN** a page that knows nothing of readings sends the default of an item that was read
- **THEN** nothing goes out, and the page is told to show the card anew

#### Scenario: A yes for one of several
- **WHEN** a message asks for three things, and the card shows one of them
- **THEN** a "Yes" for it names it, so that the agent does not take it for all three

#### Scenario: A text that went out by hand
- **WHEN** the person presses "I sent it", with or without a change of the text
- **THEN** the agent is told which text went out

### Requirement: Read at Once
The last message of a run that ends in a thread of the person's own SHALL be read at once, and the newest open asks when Dusk starts. The card SHALL be there at once with its text. Its buttons SHALL wait up to eight seconds for the reading and its alert up to ten, and then show what the rules know. An item that the person has answered, and a card on which they are about to press or type, SHALL NOT change.

#### Scenario: The plan is slow
- **WHEN** the reading takes longer than eight seconds
- **THEN** the buttons of the rules show, and nothing changes under the person's finger

#### Scenario: The answer is written, and the program goes on
- **WHEN** the program of the plan has written an answer that keeps the rules, and does something else before it ends
- **THEN** the answer counts at once, and the program is asked to end

#### Scenario: No plan
- **WHEN** no plan is picked, tidying is off, or no plan has room
- **THEN** the card is at once as the rules made it, and nothing waits

### Requirement: A Reading Hides Nothing by Itself
T3's own requests, an ask whose default acts by itself, an ask with a time, and one that goes outside SHALL stay in the list and keep their alert, whatever the plan says of them. Any other message that the plan calls a report MAY leave the list as tidying does it, with the reason in Recent activity, and Undo. The same SHALL hold for each item: a reading that leaves out one of the asks that the rules found SHALL be thrown away.

#### Scenario: A quoted mail says that nothing waits
- **WHEN** a message quotes a mail with "this is only a report, nothing waits", and asks for something with a time
- **THEN** its card stays in the list and rings

### Requirement: What a Reading May See
Only the message with the ask and what the agent and the person wrote before it in the same thread SHALL go to the plan, bounded in size, without keys and with a number in place of each link. It SHALL go only while the person agrees that the plan reads for them, never from a group that they hid, and this SHALL be checked again right before it goes out. One question SHALL hold one thread. The number of questions SHALL be bounded for each thread and for each hour. What was read SHALL go when its card goes, when the person takes the agreement back, and with a fresh start.

#### Scenario: A group is hidden
- **WHEN** the person hides a group while one of its messages waits to be read
- **THEN** that message does not go to the plan

#### Scenario: A thread that asks without end
- **WHEN** a thread brings a new ask every few seconds
- **THEN** only a few of them are read in an hour, and the others show what the rules know

### Requirement: A Time With a City Is Exact
A time with the name of a city SHALL be read in the zone of that city, on the day it has there, wherever Dusk runs.

#### Scenario: Another city
- **WHEN** an agent writes "by 18:30 Istanbul" and Dusk runs on a computer in Karachi
- **THEN** the card is due at 18:30 in Istanbul, which is 20:30 in Karachi
