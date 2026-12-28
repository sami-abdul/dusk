## ADDED Requirements

### Requirement: Not Sent Lists Only What Still Waits
"Not sent" SHALL list what waits on a closed card by how that card ended:

- When what it was about is over where it came from, such as a merged pull request, a review given elsewhere, a due task that is done, a run that recovered or a card closed in Comms, it SHALL list nothing of it.
- When it was settled in its conversation, it SHALL list the messages that the person sent and that stopped, and SHALL NOT list text or files that were never sent. A reason that the page does not know SHALL count as this one.
- When the person or a rule put the card away, it SHALL list all of it.

What the list leaves out SHALL stay on the closed card, which says that it was not sent and has Copy for text. It SHALL stand in the box again when the card opens again. Delete in the list SHALL take only what the list shows. What goes along to a newer ask of the thread SHALL go there as before.

The draft, the files and each message SHALL keep that their card was over, so that what the list left out stays out once the page no longer has the card. What is typed, attached or sent anew SHALL begin without that, and it SHALL go when the card opens again or is put away. A window that has an older state of the card SHALL NOT change it. How a card ended SHALL be read from what the server says, also while the page keeps the card open for a person who is at it, and also for words that come to a card after it closed. When no window saw how a card ended, or the browser has no room to keep it, the list SHALL show what waits on it. Dusk SHALL NOT throw away by itself what a person typed, attached or sent.

Files that the list leaves out SHALL NOT keep the page from loading a new version. Each window SHALL decide that by the cards that it shows, so a file on a card that is still open there keeps it back, whatever another window saw.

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

#### Scenario: New words after an old end
- **WHEN** words had left the list with their card, the card opened again in another window, and the person typed something new there and pressed Done
- **THEN** "Not sent" lists the new words in every window, also when a window never saw the card open again

#### Scenario: The card closes under the person's hands
- **WHEN** a person is typing on a card and what it is about ends elsewhere
- **THEN** the card stays on screen with the text and Copy, and "Not sent" does not list it

#### Scenario: A new version of the page
- **WHEN** a file is attached to a card whose review was given elsewhere, and Dusk was updated
- **THEN** the file does not keep the page from loading the new version

#### Scenario: A file on a card that is still open in this window
- **WHEN** a plan closed a card, one window still shows it open because the person is at it, and another window shows it closed
- **THEN** the file attached in the first window keeps that window from loading a new version until the person is done
