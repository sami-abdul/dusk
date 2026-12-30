# inbox-replies Specification

## Purpose
Where typed text is kept, when a reply counts as sent, and which ask it belongs to.

## Requirements

### Requirement: Not Sent Lists Only What Still Waits
"Not sent" SHALL list what waits on a closed card by how that card ended:

- When what it was about is over where it came from, such as a merged pull request, a review given elsewhere, a due task that is done, a run that recovered or a card closed in Comms, it SHALL list nothing of it.
- When it was settled in its conversation, it SHALL list the messages that the person sent and that stopped, and SHALL NOT list text or files that were never sent. A reason that the page does not know SHALL count as this one.
- When the agent asked again on a newer card, it SHALL list all of it while an open card of the same thread is on the page, and after that as when it was settled in its conversation.
- When the person or a rule put the card away, it SHALL list all of it.
- When Dusk has the card no more, it SHALL list the messages that stopped, and SHALL NOT list text or files that were never sent.

What the list leaves out SHALL stay on the closed card, which says that it was not sent and has Copy for text. It SHALL stand in the box again when the card opens again. Delete in the list SHALL take only what the list shows. What goes along to a newer ask of the thread SHALL go there as before.

The page SHALL ask the server how a card ended that it does not have, once for each such card, and again after the connection was lost or the snapshot shows any change of the groups or of the group of a workstream. While a group is hidden, it SHALL ask again also when new cards come from the server. The answer SHALL be kept in the memory of the page alone, and SHALL NOT count any more once the page has the card again, also when it comes only then. Until there is an answer the list SHALL leave that card out. When the server cannot say, the list SHALL show what waits on the card. While a group is hidden, it SHALL show nothing of a card that the server cannot say anything about or has no more, because that card may have stood there, and after a change of the groups it SHALL show nothing of a card that the page does not have until the server has answered anew. A card that was asked for SHALL come with the title and the group that it has now. Its words SHALL NOT go along to a newer ask. A card that is open and not on the page, such as on a machine that is off, SHALL be listed with all that waits on it.

The server SHALL give at most 100 cards for one question, as the page would show them. It SHALL name those that it has no more, and SHALL say nothing of a card in a hidden group. Only who may read the cards SHALL get an answer.

Dusk SHALL NOT note how a card ended with what a person typed, attached or sent, and SHALL NOT throw any of that away by itself.

Files that the list leaves out SHALL NOT keep the page from loading a new version. Each window SHALL decide that by the cards that it shows and those it asked for, so a file on a card that is still open there keeps it back, whatever another window saw. While nothing is known of a card, its files SHALL keep it back.

#### Scenario: A review given elsewhere
- **WHEN** a person typed words on the card of a review request, and the request is settled on GitHub
- **THEN** "Not sent" does not list them, and the closed card has them with Copy

#### Scenario: A message the agent never got
- **WHEN** a person pressed Send, the message stopped, and the question was then answered in T3
- **THEN** "Not sent" lists the message, and leaves out what else was typed there and never sent

#### Scenario: Done with text in the box
- **WHEN** a person presses Done on a card that holds text
- **THEN** the text stands under "Not sent", as the notice says

#### Scenario: The closed card leaves the page
- **WHEN** words had left the list with their card, and newer closed cards push that card out of the page's list
- **THEN** the words do not come back to "Not sent", also after a reload

#### Scenario: The review is asked for anew
- **WHEN** the same review is requested again and its card opens
- **THEN** the words stand in its box

#### Scenario: New words that another window wrote
- **WHEN** words had left the list with their card, the card opened again, and the person typed something new in another window and pressed Done there
- **THEN** "Not sent" lists the new words in every window, also in one that never saw the card open again

#### Scenario: A message is taken back while the card closes
- **WHEN** a person takes a message back in one window, and another window hears in that moment that the card closed
- **THEN** the message is gone, and nothing goes out

#### Scenario: The server does not answer
- **WHEN** words were kept for a card that the page does not have, and the server cannot say how it ended
- **THEN** "Not sent" lists the words, unless a group is hidden

#### Scenario: The agent asked again
- **WHEN** words were typed on a card, and the agent asked again on a newer card of the same thread
- **THEN** "Not sent" lists the words while a card of that thread is open, and leaves them out once none is

#### Scenario: The card moves into a hidden group
- **WHEN** "Not sent" lists words of a card that the page does not have, and its workstream moves into a group that was hidden before
- **THEN** the list leaves the words out at once, also when the server cannot say where the card stands now

#### Scenario: The card closes under the person's hands
- **WHEN** a person is typing on a card and what it is about ends elsewhere
- **THEN** the card stays on screen with the text and Copy, and "Not sent" does not list it

#### Scenario: A new version of the page
- **WHEN** a file is attached to a card whose review was given elsewhere, and Dusk was updated
- **THEN** the file does not keep the page from loading the new version

#### Scenario: A file on a card that is still open in this window
- **WHEN** a plan closed a card, one window still shows it open because the person is at it, and another window shows it closed
- **THEN** the file attached in the first window keeps that window from loading a new version until the person is done

### Requirement: Closed cards accept the same IDs as card links

The server SHALL accept a card ID up to the card path limit of 1,400 characters when the page asks how the card ended. The page SHALL group IDs by their size in the address and send at most 100 at a time.

#### Scenario: One long form ID beside a short ID

- **WHEN** the page asks about a T3 form with a 430-character card ID alongside a short card ID
- **THEN** the server answers for both with the same rules for hidden and missing cards as for any other ID

#### Scenario: A hundred long IDs on one page

- **WHEN** a page has drafts for 100 cards with 430-character IDs that closed at their source
- **THEN** the page asks about each once in requests that fit the server's address limit and lists none of those drafts under "Not sent"
- **AND** the saved text stays available on each closed card
