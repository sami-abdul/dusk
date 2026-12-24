## ADDED Requirements

### Requirement: One Press Sends A Person's Own Words
In Comms, Enter or the button beside the box SHALL send a reply that the person typed themself, without a second step. That press SHALL be the confirmation that the send guard asks for, for exactly the words in the box. Shift and Enter SHALL start a new line, and so SHALL Return on a device that is worked by touch. The box SHALL name who gets the reply, and for a Slack channel that is the channel. Enter SHALL send nothing while it is held down after its first press, while a word is being composed, while the box is empty or holds more than the service takes, and while the server does not answer.

#### Scenario: Enter
- **WHEN** the person writes "Thursday works." to somebody in Slack and presses Enter
- **THEN** the box is empty, and a notice says "Sending to" with that person's name and offers Undo

#### Scenario: A phone
- **WHEN** the person presses Return on a phone's keyboard
- **THEN** a new line starts, and the button sends the reply with one press

#### Scenario: Two quick presses
- **WHEN** the person presses Enter twice in a row
- **THEN** one reply goes out

### Requirement: Five Seconds To Take It Back
The server SHALL keep a reply for five seconds before it hands it to the service, and SHALL send it once at most. Until then the person SHALL be able to take it back from the notice, whatever they look at, and from the conversation. Undo SHALL put the words back into the box, before anything typed there since, and SHALL lead to the conversation. When it is too late, Undo SHALL say so. What another window has typed for the same message SHALL stay there. The card of the conversation in Needs You SHALL stay open until the reply is out.

#### Scenario: Undo
- **WHEN** the person presses Undo within five seconds
- **THEN** nothing goes out, the words are in the box, and the conversation waits on the person again

#### Scenario: Too late
- **WHEN** the person presses Undo after the reply was handed over
- **THEN** the notice says that it went out already

#### Scenario: They write again meanwhile
- **WHEN** the other person writes a second message within the five seconds
- **THEN** the reply goes out as an answer to the first one, and the second one waits on the person

### Requirement: Once Or Not At All
A reply SHALL go out also when the page that sent it is closed. After a restart, or when the computer slept, the server SHALL send a waiting reply only when that is at most half a minute late, and otherwise SHALL give it back with the reason. It SHALL store that a reply is going out before it calls the service, and SHALL NOT send a reply again by itself after that. Two replies in one conversation SHALL go out in the order they were written. A page that gets no answer to the press SHALL ask the server what became of the reply, and until it knows, SHALL keep the words and offer no second send.

#### Scenario: The page is closed
- **WHEN** the person presses Enter and closes the page at once
- **THEN** the reply goes out after five seconds, or it never reached the server and the next page says that nothing was sent

#### Scenario: An update in between
- **WHEN** Dusk restarts within the five seconds and is back ten seconds later
- **THEN** the reply goes out once

#### Scenario: A longer stop
- **WHEN** Dusk stops within the five seconds and starts again an hour later
- **THEN** nothing goes out, and the conversation says "Not sent" with the reason

#### Scenario: Two replies in a row
- **WHEN** the person answers two messages of one conversation, and Slack is slow to take the first reply
- **THEN** the second one goes out after the first

#### Scenario: Dusk stops while a reply goes out
- **WHEN** Dusk stops after it began to hand over the reply
- **THEN** it does not send it again, and the conversation asks the person to look whether it arrived

### Requirement: What Became Of It
The window that sent a reply SHALL say when it is out. Every browser SHALL say once when a reply did not go out or may not have arrived, with a way to its conversation. The conversation SHALL show a reply that did not go out with the reason, a way to send it as it is and a way to change it. For one that may have arrived it SHALL ask the person to look there first, and SHALL offer it again only after they said that it did not arrive.

#### Scenario: The service refuses it
- **WHEN** Slack refuses the reply because the account was signed out
- **THEN** the notice and the conversation say that it was not sent and why, and the words are still there

#### Scenario: No answer from the service
- **WHEN** Slack gives no clear answer
- **THEN** the conversation says "Not sure it arrived", and the reply does not go out a second time

### Requirement: An Agent's Words Keep The Slide
Words that an agent wrote SHALL go to a person only after the person has read them over and slid, also when the person put them into the box of their own reply and changed them there. This SHALL last until the box is empty. When such a reply is taken back or does not go out, it SHALL need the slide again.

#### Scenario: A draft that closed is used below
- **WHEN** the person puts the words of a closed draft into the box and presses Enter
- **THEN** a new line starts, and the button leads to the slide

#### Scenario: Slack refused it
- **WHEN** Slack refuses a reply that an agent wrote
- **THEN** the conversation says "Not sent" and offers the slide, not a button that sends

### Requirement: Outlook Saves At Once
For an account where a reply is only saved as a draft, Enter SHALL save it at once, and the page SHALL say that the person has to send it there.

#### Scenario: Enter in a reply by Outlook
- **WHEN** the person presses Enter in a reply to an email that came through Outlook
- **THEN** the draft is in Outlook, and the notice says to open Outlook and send it there
