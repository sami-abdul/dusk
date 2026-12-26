# comms-replies Specification

## Purpose
How a reply from Comms leaves, how it is taken back, and what the person hears of it.

## Requirements

### Requirement: One Press Sends A Person's Own Words
In Comms, Enter or the button beside the box SHALL send a reply that the person typed themself, without a second step. That press SHALL be the confirmation that the send guard asks for, for exactly the words in the box. Shift and Enter SHALL start a new line, and so SHALL Return on a device that is worked by touch. Alt and Enter SHALL send nothing. The box SHALL name who gets the reply, and for a Slack channel that is the channel. Enter SHALL send nothing while it is held down after its first press, while a word is being composed (including Safari's key code 229), while the box is empty or holds more than the service takes, and while the server does not answer.

#### Scenario: Enter
- **WHEN** the person writes "Thursday works." to somebody in Slack and presses Enter
- **THEN** the box is empty, and a notice says "Sending to" with that person's name and offers Undo

#### Scenario: A phone
- **WHEN** the person presses Return on a phone's keyboard
- **THEN** a new line starts, and the button sends the reply with one press

#### Scenario: Two quick presses
- **WHEN** the person presses Enter twice in a row
- **THEN** one reply goes out

#### Scenario: Alt with Enter
- **WHEN** the person presses Alt and Enter in the reply box
- **THEN** nothing is sent

### Requirement: Five Seconds To Take It Back
The server SHALL keep a reply for five seconds before it hands it to the service, and SHALL send it once at most. Until then the person SHALL be able to take it back from the notice, whatever they look at, and from the conversation. Undo SHALL put the words back into the box, before anything typed there since, and SHALL lead to the conversation. When Dusk does not answer an Undo, the page SHALL repeat it every second for the first minute and every fifteen seconds after that, even on a page that heard no new state for minutes, and SHALL say so when it was too late. What another window has typed for the same message SHALL stay there and SHALL NOT show under "Sending". While a reply is on its way, archiving the conversation SHALL wait and explain why, while putting only a draft away SHALL keep working. The card of the conversation in Needs You SHALL stay open until the reply is out.

#### Scenario: Undo
- **WHEN** the person presses Undo within five seconds
- **THEN** nothing goes out, the words are in the box, and the conversation waits on the person again

#### Scenario: Undo while Dusk does not answer
- **WHEN** the person presses Undo while Dusk is restarting or briefly unreachable
- **THEN** the conversation says "Taking it back" and asks the person to keep the page open until Dusk answers, repeats Undo every second once Dusk answers, and puts the words back into the box (or says it was too late)

#### Scenario: Too late
- **WHEN** the person presses Undo after the reply was handed over
- **THEN** the notice says that it went out already

#### Scenario: Archive while a reply is on its way
- **WHEN** the person clicks Archive while a reply in that conversation is waiting or leaving
- **THEN** the server refuses archiving, the Archive button explains that it waits until the reply is out, and putting only a draft away still works

#### Scenario: They write again meanwhile
- **WHEN** the other person writes a second message within the five seconds
- **THEN** the reply goes out as an answer to the first one, and the second one waits on the person

### Requirement: Once Or Not At All
A reply SHALL go out also when the page that sent it is closed. After a restart, or when the computer slept, the server SHALL give a waiting reply its five seconds again as long as it is within about half a minute of the press, and otherwise SHALL give it back with the reason. The server SHALL claim a waiting reply with one conditional update before calling the service, SHALL resume waiting replies only after it listens, and SHALL NOT send a reply again by itself after that. Before writing `going`, the server SHALL check the account's switches, sign-in, and whether the conversation was answered or closed in the account itself; if it cannot leave, the reply SHALL come back with the reason. Two replies in one conversation SHALL go out in the order they were written. A page that gets no answer to the press SHALL ask the server what became of the reply, and until it knows, SHALL keep the words in its own storage and offer no second send.

#### Scenario: The page is closed
- **WHEN** the person presses Enter and closes the page at once
- **THEN** the reply goes out after five seconds, or it never reached the server and the next page says that nothing was sent

#### Scenario: An update in between
- **WHEN** Dusk restarts within the five seconds and is back ten seconds later
- **THEN** the waiting reply gets its five seconds again and goes out once unless undone

#### Scenario: A longer stop
- **WHEN** Dusk stops within the five seconds and starts again an hour later
- **THEN** nothing goes out, and the conversation says "Not sent" with the reason

#### Scenario: Answered or blocked before it leaves
- **WHEN** the conversation is answered in the account itself, or the account is disabled or its sign-in expires during the five seconds
- **THEN** nothing goes out, and the reply comes back with the reason

#### Scenario: Two replies in a row
- **WHEN** the person answers two messages of one conversation, and Slack is slow to take the first reply
- **THEN** the second one goes out after the first

#### Scenario: Dusk stops while a reply goes out
- **WHEN** Dusk stops after it began to hand over the reply
- **THEN** it does not send it again, and the conversation asks the person to look whether it arrived

### Requirement: What Became Of It
The window that sent a reply SHALL say when it is out. Every browser SHALL say once when a reply did not go out or may not have arrived, with a way to its conversation. The conversation SHALL show a reply that did not go out with the reason, a way to send it as it is (naming the reply it replaces) and a way to change it. When a reply did not go out on a message that no longer has a box, a notice above the composer SHALL show the words and the reason with Copy, Drop and (when another message can be answered) Use it below. For one that may have arrived it SHALL ask the person to look there first, SHALL refuse a new reply to that message meanwhile, and SHALL offer it again only after they said that it did not arrive.

#### Scenario: The service refuses it
- **WHEN** Slack refuses the reply because the account was signed out
- **THEN** the notice and the conversation say that it was not sent and why, and the words are still there

#### Scenario: No answer from the service
- **WHEN** Slack gives no clear answer
- **THEN** the conversation says "Not sure it arrived", refuses any second reply to that message, and the reply does not go out a second time

#### Scenario: A reply comes back after the conversation moved on
- **WHEN** a reply comes back on a message that was answered elsewhere and no longer has a box
- **THEN** a notice above the composer says "Your reply did not go out." with the reason, and dropping or using it forgets it on the server first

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
