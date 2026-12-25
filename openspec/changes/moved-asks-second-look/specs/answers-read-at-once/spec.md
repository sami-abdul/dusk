## MODIFIED Requirements

### Requirement: An Item Moved to Another Day
When the person's words put an item off to a day that they name, the item SHALL stay open under that day, with a time only when they named one. Its card SHALL stand in the list where that day puts it, and SHALL NOT look pressing because of what the item was before. An item that was settled, by earlier words or by a button, SHALL open again under the day. The item SHALL say "Moved to" and the day, show the words and offer Undo, which gives it its old day back. It SHALL keep its buttons and count as open, and a press on all defaults SHALL leave it out.

Such words are no answer when the person types them on the item itself either: the item SHALL stay open, and the agent SHALL get them behind the number of the item.

Of several days for one item the one that was written last SHALL count. An answer to the item SHALL take the day away, `Not now` SHALL leave it as it is, and "later" without a day SHALL leave the day as it is and keep the item for the person's own next words. Neither the agent's closing words nor the word rules SHALL close a moved item, also when the agent is done before the plan has read the words. A newer ask of the agent for the same SHALL take its place.

A day SHALL count only when the calendar has it, when it is no earlier than the words and no more than a year after them, and when the words that move the item stand in the message and name that day: by its date, its weekday, or its distance, as in "tomorrow" or "in two weeks". Words in letters that Dusk cannot check SHALL count as the plan reads them. When the words name no day or another one, the item SHALL stay open without a new day. Without a plan an exact date in a line with the item's number SHALL count, and any other wording SHALL leave the item open as it was. Words that never reach the agent SHALL move nothing.

#### Scenario: Next week
- **WHEN** the person writes "1. Move to Tuesday next week." on a card with three items, and answers the other two
- **THEN** these two close, and the first stays open and says "Moved to" with that Tuesday and the words

#### Scenario: In the field of the item
- **WHEN** the person types "Move to Tuesday next week" as their answer to the second item
- **THEN** the page says before they send it that the item stays open, the agent gets "2. Move to Tuesday next week", and the item goes under that Tuesday

#### Scenario: A day that nobody named
- **WHEN** the person writes "2. later", and the plan gives the item tomorrow
- **THEN** the item stays open without a new day, and the card says that these words keep it open

#### Scenario: Back to the old day
- **WHEN** the person presses Undo beside it
- **THEN** the item has its old day again, and stays open

#### Scenario: Another day since then
- **WHEN** the person presses Undo beside a day, and later words have given the item another one by then
- **THEN** the newer day stays, and the page says that nothing was moved back

#### Scenario: Without a plan
- **WHEN** no plan can read, and the person writes "1. Move to Tuesday next week."
- **THEN** the item stays open under its old day, and nothing closes it

## ADDED Requirements

### Requirement: Words That Move Something Beside a Button
A button that the person presses SHALL count and SHALL go to the agent, whatever they type beside it. The one exception stays a line with the number of the same item, which counts more than its button.

The item of the button SHALL stay open when the words beside it surely move it: when it goes on `Not now` or waits for the person to do something first, and when the card has only this item and the words say no more than "Move it to Tuesday". Any other words that move something SHALL be read for each item of the card, those with an answer too, and the card SHALL stay until they are read. When they move an item, it SHALL be open under its new day. When no day can be taken from them, the answer of a button SHALL stand, and the card SHALL stay and say which words keep it. When they move nothing on the card, the card SHALL close as the buttons said, with Undo.

When nobody can read them, a card with one item SHALL close by its button, and a card with several SHALL stay open. When Dusk stops while they are read, the card SHALL stay and say which words keep it. On a linked computer they SHALL be read after the next start, and the card SHALL go by that.

Words that the person typed after a press SHALL be able to move its item, and a press that they made after the words SHALL stand, also when both waited for a connection.

Of what the person types on an item itself, the first line SHALL be about that item. When only a later line moves something else, the item SHALL be answered, and the words SHALL be read as above.

Beside Send the page SHALL say what the words do: that the card stays open, or that it closes unless they move something.

#### Scenario: A move without a day
- **WHEN** the person presses `Done` on the only item, types "Move the review to Friday." beside it, and the plan gives it another day
- **THEN** the item keeps its answer, the card stays open and shows these words, and Undo closes it

#### Scenario: Something else moves too
- **WHEN** the person presses "Yes" on a card with one item and types "Move the standup to Friday too." beside it
- **THEN** the agent gets the yes with these words, and the card closes when the plan finds nothing in them for it, or at once when no plan can read

#### Scenario: The others
- **WHEN** the person presses `Done` on the first of three items, types "Move the others to Tuesday next week." and sends both
- **THEN** the first closes, the other two stay open under that Tuesday, and the agent gets "1. Done." with the words below it

#### Scenario: One that was answered before
- **WHEN** the person presses `Done` on the last open item and types "Move the first one to Tuesday after all."
- **THEN** the card stays, and the first item is open again under that Tuesday

#### Scenario: The only item
- **WHEN** the person presses `Done` on a card with one item and types "Move it to Tuesday."
- **THEN** the page says that the card stays open, and it does

#### Scenario: An answer and a move in one field
- **WHEN** the person types "The blue one." on an item, and "Move the standup to Friday." in a new line below it
- **THEN** the item is answered, the agent gets both lines, and the card goes by what the plan reads in them

### Requirement: Words That Keep a Card Open
A card that stays open only because the person's words move something, when nobody could read what or to which day, SHALL say so, show these words and offer Undo. It SHALL say nothing of the kind while it says that the words are being read, which is for ten seconds at most, and nothing for an item that shows its new day.

Undo SHALL mean that the words move nothing, and SHALL send nothing. What they left open SHALL stay open, and the card SHALL then go as it would have without them. An item that the same words gave a day SHALL keep it, with an Undo of its own. When nothing is open, the card SHALL close, with Undo. So SHALL a card with a single open item that nobody could read the words for, when they say more than a move and ask nothing: they were the answer to it. Words beside a button for another item, or beside one that put the item off, SHALL NOT be taken for its answer, but a line with the number of the item SHALL. A card for a sign-in SHALL stay open. Undo beside words that no longer keep the card open SHALL change nothing, and the page SHALL say so.

#### Scenario: No plan, several items
- **WHEN** no plan can read, the person presses `Done` on the last open item of a card with several, and types "Move the first one to Tuesday after all."
- **THEN** the card stays with all of its answers and says "Kept open, because you moved something" with these words, and Undo closes it

#### Scenario: An answer that looks like a move
- **WHEN** no plan can read, and the person writes "Move the file to tomorrow's folder." to a card with one item
- **THEN** the card stays and shows these words, and Undo takes them for the answer and closes it

#### Scenario: Put off without a day
- **WHEN** the person writes "Not now, I will come back to it." to a card, and the agent answers "Fine, nothing is needed until then."
- **THEN** the card stays, says "Kept open, because you put it off" with these words, and their own next words settle it

#### Scenario: A move without a day that can be read
- **WHEN** no plan can read, and the person writes "Move it to Tuesday next week." to a card with one item
- **THEN** the card says "Kept open, because you moved it", and after Undo it is as it was before the words

### Requirement: Questions Keep Their Place in a List
While the pointer, a finger or the keyboard is in the list of Needs you or in the short list of questions beside a workstream, a question whose day changes SHALL keep its place there. It SHALL go to its new place once nobody is in the list, or after two minutes without a sign of anybody. The press of a finger that has just lifted SHALL land first.

#### Scenario: The next question
- **WHEN** the person has moved a question to another day in their own words, and points at the next one in the list as these are read
- **THEN** nothing in the list changes its order, and the press opens the question below the pointer
