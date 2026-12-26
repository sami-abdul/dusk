## ADDED Requirements

### Requirement: The page says when Dusk does not answer
When the live connection is lost and Dusk does not answer, the page SHALL say so in one line on every screen, in setup and over open windows. The line SHALL name what is known: that Dusk is not running, that the computer it runs on does not answer, or that this device is offline. It SHALL say from when the things on the page are, and that the page carries on by itself. On the computer that runs Dusk it SHALL show the command that starts Dusk. A restart asked for on this page SHALL keep its own message, in a notice or in the WhatsApp panel. The line SHALL show only when that message is gone and Dusk still does not answer. An interruption of a few seconds SHALL not show the line.

#### Scenario: Dusk is stopped while a page is open on its computer
- **WHEN** Dusk is stopped and a page is open on the same computer
- **THEN** within five seconds the page says "Dusk is not running", shows the command that starts it and the time of the last update, on whichever screen is open

#### Scenario: The computer sleeps while a phone has the page open
- **WHEN** nothing answers at the address of Dusk
- **THEN** the page names the computer and says that it does not answer and may be asleep or off

#### Scenario: Dusk is stopped behind Tailscale Serve
- **WHEN** the address answers with 502 because Dusk is stopped on that computer
- **THEN** the page says that Dusk is not running on that computer

#### Scenario: The wifi is off on the computer that runs Dusk
- **WHEN** the browser says it is offline and Dusk still answers on the same computer
- **THEN** the page says nothing, and a reply can be sent

### Requirement: The page carries on by itself
While Dusk does not answer, the page SHALL look for it every two seconds while it is visible, and at once when it becomes visible again or the network returns. When Dusk answers, the page SHALL load the current state and take the line away without a press. An open Workstreams screen SHALL read its rows again, because that state does not hold them. A page that comes back into view after its live connection has been silent for longer than one sign of life SHALL connect again at once. A page that is still loading the current state over a slow network SHALL NOT start that over. A connection from before Dusk was gone SHALL be replaced, also when the state was still on its way over it. Text typed meanwhile SHALL be kept.

#### Scenario: Dusk starts again
- **WHEN** Dusk is started again after a stop
- **THEN** the page shows the current state within five seconds, without a reload, and the text in an open reply is still there

#### Scenario: Workstreams is open while Dusk is stopped
- **WHEN** Workstreams shows its rows and Dusk is stopped for an hour
- **THEN** the rows are read again as soon as Dusk answers, without a press

#### Scenario: A phone on a slow network
- **WHEN** the current state needs twenty seconds to arrive, and Dusk answers all the while
- **THEN** the page shows it after these twenty seconds

#### Scenario: A phone comes out of a pocket
- **WHEN** a page was frozen for an hour and becomes visible again
- **THEN** it loads the current state at once, or says that Dusk does not answer

### Requirement: No raw error for a request without an answer
A request that got no answer SHALL be reported with the reason the line gives: "Dusk is not running", "Dusk does not answer" or "This device is offline". The browser's own words, such as "Failed to fetch", SHALL not reach the screen. Such a failure SHALL still count as uncertain where a send may have gone through.

#### Scenario: A check asked for while Dusk is stopped
- **WHEN** a person presses "Check everything now" while Dusk is stopped
- **THEN** the notice says that Dusk is not running

#### Scenario: A send behind Tailscale Serve
- **WHEN** a person sends an answer from a phone and the address says 502 because Dusk is stopped
- **THEN** the notice says that nothing was sent and gives the reason of the line, and the text stays in the box

### Requirement: Every screen opens while Dusk is stopped
A page that was open for a few seconds before Dusk stopped SHALL open every screen, window and menu of Dusk, also one that was not opened before. A screen, or a picture, table or page in a message, that could not load its content SHALL load it as soon as Dusk answers, without a press. Each request that hung while Dusk came back and fails after that SHALL be made once more. A part that got lost while the page loaded it ahead SHALL be loaded when Dusk is back. The page SHALL NOT reload to fetch a missing part while Dusk does not answer.

#### Scenario: A screen opened for the first time while Dusk is stopped
- **WHEN** Dusk is stopped and a person opens Workstreams, which this page has not shown yet
- **THEN** the screen opens and says that Dusk does not answer, and shows the work as soon as Dusk runs again

#### Scenario: The first look for tools is pressed while Dusk is stopped
- **WHEN** a person presses "Find my tools" and Dusk does not answer, and then runs again
- **THEN** Dusk looks for the tools without a second press, because the person already said yes

#### Scenario: A thread is read while Dusk stops
- **WHEN** the messages of a thread are on the screen and Dusk stops for a minute
- **THEN** the messages stay, and the new ones come by themselves when Dusk is back

### Requirement: Opening Dusk while it is stopped
A browser that has opened Dusk before, on the same computer or over https, SHALL show a page of Dusk's own when Dusk does not answer, at the latest after ten seconds. The page SHALL say what is known in the words of the line, show the command that starts Dusk on its own computer, and open Dusk as soon as it answers. While Dusk opens, the page SHALL say so and give it half a minute before it tries once more. It SHALL hold no card, message or name of a person. Every other request SHALL go to the network as before.

#### Scenario: A bookmark opened while Dusk is stopped
- **WHEN** a person opens the address of Dusk on its computer while it is stopped
- **THEN** they see "Dusk is not running" with the command, and Dusk opens by itself once it runs

#### Scenario: A phone opens Dusk while the computer sleeps
- **WHEN** a phone opens the https address and nothing answers
- **THEN** it sees that the computer does not answer and may be asleep or off, and Dusk opens by itself once it answers

### Requirement: A slow start is not a failure
While the files of the page are still on their way, the page SHALL say after eight seconds that Dusk is still loading, without a button. After thirty seconds it SHALL also offer to reload. When a file could not be loaded, or the page's program failed as it started, it SHALL say at once that Dusk could not load, and offer to reload.

#### Scenario: A phone on a slow network
- **WHEN** the page needs twelve seconds to load
- **THEN** after eight seconds it says "Dusk is still loading. It opens by itself." and then shows Dusk without a press
