## ADDED Requirements

### Requirement: One Choice Says How Dusk Alerts In A Browser
Settings SHALL offer one choice for this browser: "Off", "Notifications" and "Notifications with sound". A browser that got alerts before this version SHALL have "Notifications". Another window of the same browser SHALL follow at once. Only a press on the choice SHALL ask the browser for its permission. Where the browser gives none, the choice SHALL still count for the open page, and the page SHALL say that notices come only while Dusk is open, why, and what to do.

#### Scenario: Alerts on since before
- **WHEN** a person who has alerts on opens this version for the first time
- **THEN** the choice says "Notifications", nothing asks them, and alerts come without a sound

#### Scenario: Off
- **WHEN** a person chooses "Off" in one browser
- **THEN** that browser shows no notice, no notification and plays nothing, and their other browsers go on as before

#### Scenario: The browser refuses
- **WHEN** a person chooses "Notifications with sound" in a private window that refuses notifications
- **THEN** new cards show in the open page and ring there
- **AND** the page says that this is so only while Dusk is open, and what stands in the way of the rest

#### Scenario: Between the two
- **WHEN** a person who has "Notifications" chooses "Notifications with sound", or the other way round
- **THEN** the browser asks nothing, and the next card that needs them follows the new choice, also while Dusk is closed

#### Scenario: The server does not answer
- **WHEN** a person changes the choice twice in a row and neither change reaches the server
- **THEN** the choice stands again on what the server took last, and the page says that it could not change it

### Requirement: A New Card Shows In The Open Page
While Dusk is in view, a card that newly needs the person SHALL show as a notice at the top right, and on a phone at the top, with its title, its workstream and "Open". It SHALL follow the same rules as an alert: the kinds that are on, the quiet hours, snoozed and hidden cards. Several at once SHALL be one notice that says how many. There SHALL be no notice for the card on the screen, none for a newer card of its thread, which the open card itself leads to, and none during setup. A notice SHALL stand under the buttons in the head of the page and cover no action of a card, no row of the list and not the reply field. The words of the page SHALL NOT be read through it. It SHALL go when its card is opened or answered, on any device.

#### Scenario: A card while the person works in Dusk
- **WHEN** an agent asks a question while the person reads another card
- **THEN** a notice at the top right names the card and its workstream, "Open" opens it, and the system shows no notification in that browser

#### Scenario: Five at once
- **WHEN** a linked machine brings five cards
- **THEN** one notice says that five new cards need the person, and names their workstreams

#### Scenario: Dusk is open and out of view
- **WHEN** a card needs the person while Dusk is open behind another window or in another tab
- **THEN** the system's notification comes, as with Dusk closed

#### Scenario: No notification goes to this browser
- **WHEN** a card needs the person while Dusk is out of view in a browser that gets no notification for it, such as one whose last notification was refused
- **THEN** the notice waits at the top right for the next look at Dusk

#### Scenario: A tablet is turned
- **WHEN** the page changes between phone and computer while a notice stands
- **THEN** the notice stands at its place in the page as it is now

#### Scenario: The person did it
- **WHEN** the person opens a card again, takes a Done back, raises a priority or removes a rule that hid cards
- **THEN** none of the cards that come back alerts

### Requirement: One Short Sound
With "Notifications with sound" a card that alerts SHALL come with one short sound that is heard beside music and in a room with people. The open page SHALL play Dusk's own sound, in one window of the browser. Where no page can, the system's notification SHALL ring where the system does that. Cards that come within ten seconds SHALL ring once. There SHALL be no sound in the quiet hours, also not for an urgent card, and none for a card that was answered, snoozed or hidden before it rang. With "Notifications" everything SHALL be silent, the system's notification included.

#### Scenario: Two windows of one browser
- **WHEN** a card needs the person while two windows of one browser have Dusk open
- **THEN** one of them rings, once, and the system's notification in that browser is silent

#### Scenario: Before the first press
- **WHEN** a browser allows no sound because nobody pressed anything in the page since it was opened
- **THEN** no error shows, the system's notification rings where the system does that, and the first press in the page allows the next sound
- **AND** where nothing could ring, the page says so once at the next look, with a button that allows sound

#### Scenario: Headphones that sleep
- **WHEN** a card needs the person and what plays the sound takes some seconds to wake up
- **THEN** the page rings once it is awake, and where it does not start within five seconds the page says at the next look that it could not ring

#### Scenario: An hour without a sound
- **WHEN** a card needs the person, and the computer's sound starts a moment later than the page plays
- **THEN** the sound is heard from its beginning

#### Scenario: Answered on the phone
- **WHEN** a person answers a card on their phone while their laptop sleeps, and the laptop wakes later
- **THEN** the laptop does not ring for that card

#### Scenario: An urgent card at night
- **WHEN** an urgent card needs the person in the quiet hours
- **THEN** it alerts them without a sound

### Requirement: The Choice Says What The Sound Does Here
"Play it" beside the choice SHALL play the sound, whatever is chosen. While the browser holds the sound back because nobody pressed anything in the page since it was opened, the choice SHALL say so in one sentence, until the next press. Where a browser rings less than the choice promises, the page SHALL say so in one sentence beside the choice, for this browser on this device, and SHALL say nothing about it elsewhere. The page SHALL NOT promise a sound that this browser cannot play.

#### Scenario: The page was opened again
- **WHEN** a person who has "Notifications with sound" loads Settings again, and the browser lets nothing ring before a press
- **THEN** the choice says that the browser holds the sound back until they press something there, and the line goes with the next press

#### Scenario: Chrome on a Mac
- **WHEN** a person opens the choice in Chrome or Edge on a Mac, whose notifications have no sound
- **THEN** the page says that Dusk rings while it is open in a tab, and that the notification comes without a sound when it is closed

#### Scenario: Safari on a Mac
- **WHEN** a person opens the choice in Safari on a Mac, which rings when it is told to
- **THEN** nothing about a missing sound stands there, and a card rings with Dusk closed

### Requirement: An Alert Goes Where The Person Is Not
The server SHALL decide about a card once. It SHALL ask the open pages first and wait two seconds for them at most, read the card again, and send the system's notification to every signed-up browser except one in which the person works in Dusk at that moment. A page that does not answer SHALL count as closed. The server SHALL note a card as told only once a push service took the notification, a page in use has it or, where no browser is signed up for it, any open page has answered, so that nothing which stops the server loses an alert. It SHALL note that at the first one of them. When it stops, it SHALL start no more alerts, and SHALL wait two seconds at most for the push services that have one, so that the next start sends no second alert for the same card.

#### Scenario: On the computer, with a phone in the pocket
- **WHEN** a card needs the person while they work in Dusk on a computer
- **THEN** the computer shows the notice, and the phone gets its notification

#### Scenario: Answered within these seconds
- **WHEN** a card is answered in T3 or on another device while the server waits for the pages
- **THEN** no browser gets a notification for it

#### Scenario: The server stops while an alert is on its way
- **WHEN** the server stops after it asked the open pages about a card and before one of them or a push service has answered
- **THEN** the alert goes out after the next start of the server, unless somebody has dealt with the card by then

#### Scenario: A push service answers while the server stops
- **WHEN** a push service has a notification as the server is told to stop, and takes it a moment later
- **THEN** the card counts as told, and the next start sends no second notification for it

#### Scenario: A page that went to sleep
- **WHEN** a phone has Dusk open and its screen is off
- **THEN** the phone gets the notification
