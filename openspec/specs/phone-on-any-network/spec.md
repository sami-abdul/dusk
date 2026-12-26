# phone-on-any-network Specification

## Purpose
How the app behaves on a slow or broken connection and at an address without https.

## Requirements

### Requirement: The First Seconds On A Slow Network
The page SHALL show the product's mark on the colour of the theme as soon as its first file has arrived, before the stylesheet and the program are there. After 8 seconds it SHALL say under the mark that it is still loading. It SHALL NOT show a part of a screen without its looks. Where everything is there within a third of a second, no mark SHALL show. When a part it cannot start without got lost, or when it fails at its start, the page SHALL say that it could not load and offer to reload.

#### Scenario: The first opening on a slow network
- **WHEN** Dusk is opened for the first time at 400 kbit per second
- **THEN** the mark is there within 3 seconds, and the list follows without a white page between them

#### Scenario: A wait that is long
- **WHEN** the program has not arrived after 8 seconds
- **THEN** the page says under the mark that Dusk is still loading and opens by itself

#### Scenario: The stylesheet gets lost
- **WHEN** the stylesheet does not arrive
- **THEN** the page says that Dusk could not load, and "Reload" opens it once the network works

### Requirement: Copying At Every Address
Every button that copies SHALL work also where the browser offers the page no clipboard, as at an address that starts with `http`. A button in a window that covers the page SHALL work too, and the field a person was typing in SHALL keep the keyboard. Where copying fails, the button SHALL say so, and the text SHALL stay where it can be selected.

#### Scenario: A draft at a plain address
- **WHEN** a person at `http://` presses "Copy" on a draft
- **THEN** the text is on the clipboard and the button says so

#### Scenario: A code in a card
- **WHEN** a person at `http://` presses the copy button beside a sign-in code
- **THEN** the code is on the clipboard

### Requirement: Dictation Says What It Needs
The microphone SHALL be offered only where the browser can record. Where dictation is set up and the browser does not record, Settings SHALL say that browsers record only at an address that starts with `https` or on the computer itself. When the person refused the microphone, when there is none, or when another program uses it, Dusk SHALL say which of these it is and what to do.

#### Scenario: A phone at a plain address
- **WHEN** dictation is set up and Dusk is open at `http://`
- **THEN** a card has no microphone for a finger, and Settings says what it needs

#### Scenario: Refused
- **WHEN** a person presses the microphone and the browser refuses it
- **THEN** Dusk says that the browser does not let it use the microphone, and where to allow it

### Requirement: A Recording Is Not Lost
A recording SHALL be kept until it is written down, until Dusk refuses it with a reason, or until the person throws it away, which SHALL be possible all that time. When Dusk does not answer, the page SHALL say that the recording waits, and SHALL send it again when Dusk answers. It SHALL send it again too when the connection it went out on was lost, however short that was, and when Dusk refused it only because it could not tell at that moment whose device this is. While Dusk is writing down another recording, the page SHALL send the next one again by itself. A recording that Dusk refused with a reason SHALL NOT be sent again by itself, and the reason SHALL be shown, also when nothing was heard. The words SHALL join the text of the card they were spoken for, also when the person left it or opened it again meanwhile. A card that is opened again SHALL show that its recording is still on its way. When the agent asked again meanwhile, they SHALL join the text for the newer ask, marked as text typed for the older one is. A new thread SHALL NOT start while a recording for its text is running or on its way.

#### Scenario: The network drops after speaking
- **WHEN** a person stops a recording, the network is gone, and it comes back a minute later
- **THEN** the words are in the reply field without a press

#### Scenario: Back at the card
- **WHEN** a recording waits, and the person leaves its card and opens it again
- **THEN** the card says that the recording waits, and it can be thrown away there

#### Scenario: Into the pocket right after speaking
- **WHEN** a person stops a recording and puts the phone away, and the connection is dead when they look again
- **THEN** the recording goes out again by itself, and its words are in the reply field

#### Scenario: Not waiting any longer
- **WHEN** a recording waits for Dusk and the person presses "Discard recording"
- **THEN** nothing is sent, and the microphone can be used again

#### Scenario: Two recordings one after the other
- **WHEN** a person stops a second recording while Dusk still writes down the first
- **THEN** both texts arrive without a message about an error

#### Scenario: The agent asked again
- **WHEN** a recording waits and the agent asks something newer in the same card
- **THEN** the words are in the reply field, under a line that says the ask changed

### Requirement: Back From The Pocket
When somebody looks at a page that ran nothing for more than 35 seconds, the page SHALL connect anew at once. It SHALL NOT take what came in before it froze for a sign that its connection works. A hidden page on a computer, which still hears from Dusk, SHALL keep its connection. When the page asks whether Dusk is there and no answer comes within a moment, it SHALL ask again, because the connection the question went out on can be dead: at a plain address the browser takes another one for that. Where all requests share one connection, as at an address of Tailscale Serve, only the browser can give up a dead one. Until then the page SHALL say that Dusk does not answer, and SHALL connect by itself as soon as an answer comes.

#### Scenario: A card was answered elsewhere
- **WHEN** a phone was in the pocket for some minutes, its connection died without a sign, and a card was closed on the computer meanwhile
- **THEN** the card is gone from the list within seconds after the person looks

#### Scenario: Every connection from before is dead
- **WHEN** Dusk is open at a plain address, the phone was in the pocket for half a minute, and none of the connections it had open works any more
- **THEN** the page finds a new one and shows the newest state within a few seconds

#### Scenario: One connection for everything, and it is dead
- **WHEN** Dusk is open at an `https` address where all requests share one connection, and that one died without a sign
- **THEN** the page says that Dusk does not answer, and shows the newest state without a press as soon as the browser has given up the dead connection
