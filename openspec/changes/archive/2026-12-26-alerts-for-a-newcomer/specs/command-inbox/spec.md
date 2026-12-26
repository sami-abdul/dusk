## ADDED Requirements

### Requirement: One Press Turns Alerts On
In setup, in Settings and on a phone, one press SHALL lead to the browser's own question, sign the browser up and send one test alert to it. The page SHALL say what it waits for: the question, the sign-up or the test. It SHALL say when the test alert reached the browser and what to do when the person did not see it, and SHALL say so when it did not come. All of them SHALL take these words and this behaviour from one place.

#### Scenario: First time
- **WHEN** a person turns alerts on and chooses Allow
- **THEN** alerts are on in this browser, and a test alert comes with no further press
- **AND** the page says that it reached this browser, and where to allow notifications for a person who did not see it

#### Scenario: A Mac asks for itself
- **WHEN** the test alert reached Chrome, Edge or Firefox on a Mac, and macOS asks whether that browser may show notifications
- **THEN** the page says that this question stands in the top right corner of the screen, and how to answer it

#### Scenario: An app of its own on a Mac
- **WHEN** a person turns alerts on in Dusk as an app of its own on a Mac, installed by Chrome or added to the Dock by Safari, where macOS asks and the browser does not
- **THEN** the page names the card in the top right corner of the screen and how to answer it, while it waits for the answer

#### Scenario: The first sign-up takes long
- **WHEN** the browser takes half a minute to sign up with its push service, as a new one can
- **THEN** the page says that the browser signs up and that the first time takes long

#### Scenario: No answer to the question
- **WHEN** the person closes the browser's question without an answer
- **THEN** nothing comes while Dusk is closed, and the page says to ask again and choose Allow

#### Scenario: A browser that asks quietly
- **WHEN** Edge or Chrome asks with a crossed-out bell beside the address alone, tells the page within seconds that nobody answered, and takes the bell away after 18 seconds
- **THEN** the page names that bell
- **AND** when the person allows notifications there later, alerts turn on and the test alert comes with no further press
- **AND** a person who comes back when the bell is gone reads that the browser has not allowed notifications yet, beside "Ask again", which brings it back

#### Scenario: A yes after the page
- **WHEN** a person turns alerts on, goes on without an answer or chooses Block, and allows notifications later, beside the address or in the browser's settings
- **THEN** alerts turn on and one test alert comes with no further press, also when the page with the button is gone or was loaded again since

#### Scenario: The question was clicked away
- **WHEN** the person clicks the browser's question away and presses the button again
- **THEN** the browser asks again and signs up once

#### Scenario: Switched back while the browser asks
- **WHEN** the person switches alerts off in Settings again before they answer the browser's question
- **THEN** an answer that comes later turns nothing on

#### Scenario: Switched off while the browser signs up
- **WHEN** the person switches alerts off while the browser still signs up or a test is on its way
- **THEN** alerts go off as soon as that is over, and no test follows
- **AND** a person who switches them on again before that has them on afterwards

#### Scenario: Two windows
- **WHEN** a press got no answer, and alerts are turned on and off again in another window
- **THEN** the first window says that they are on, no longer that nobody answered, and turns nothing on afterwards
- **AND** what a page says about a press goes whenever another window or the browser's settings change whether alerts are on

#### Scenario: The test does not come
- **WHEN** the push service took the test and the browser does not show it within 20 seconds
- **THEN** the page says that there is no sign of it yet and what to check, and offers another test

#### Scenario: The same alert again
- **WHEN** an alert comes while an earlier one with the same tag still stands, such as a second test
- **THEN** it rings and shows again

### Requirement: A New Sign-Up Is Not Taken For A Gone One
A push service may not know a browser for some seconds after it signed up. When it says in the first half minute that a browser is gone, the server SHALL keep the browser. A test SHALL be sent again until the push service takes it or that time is over. After that time a browser that is gone SHALL be forgotten.

#### Scenario: Google does not know the browser yet
- **WHEN** Google answers the first two tries with 410 and takes the third one two seconds after the sign-up
- **THEN** the test alert arrives, and the browser goes on getting alerts

#### Scenario: A card in these seconds
- **WHEN** a card needs the person while their only browser is not known yet
- **THEN** the browser stays signed up, and a later pass alerts it for that card

#### Scenario: Really gone
- **WHEN** the push service still says after half a minute that the browser is gone
- **THEN** the server forgets it, and the page says that the test did not reach this browser

### Requirement: Alerts Work In Every Usual Browser
Alerts SHALL work in Chrome, Edge, Firefox and Chromium, also as the Linux systems ship it and as a beta, in Brave once its push service is on, and in Safari on a Mac and on an iPhone's Home Screen. The server SHALL send alerts to the push services on its own list and to no other address, so that nobody can make it send to an address inside the person's network. The list SHALL hold only names that the browsers' own sources or documents give, and `jmt17.google.com` SHALL count only as that whole name. Each alert SHALL go out as urgent, since a push service may hold back any other while a phone or a computer saves power.

#### Scenario: Chromium of a Linux system
- **WHEN** a person turns alerts on in Debian's Chromium, whose push service is at `jmt17.google.com`
- **THEN** the server takes the sign-up, and alerts arrive

#### Scenario: A phone that sleeps
- **WHEN** a card needs the person while their phone lies on the table and saves power
- **THEN** the push service hears that the alert is urgent, and Apple and Google bring such a one at once

#### Scenario: An address that is not on the list
- **WHEN** a sign-up names `https://192.168.1.10/`, `https://router.local/`, `https://evil.jmt17.google.com/` or `https://www.google.com/`
- **THEN** the server refuses it and sends nothing there

### Requirement: A Browser That Cannot Get Alerts Says What To Do
Where alerts cannot work, the page SHALL say why in plain words and what to do, for the device it is open on, and SHALL name browsers that can when another one is the only way. A sign-up that failed SHALL leave nothing behind in the browser, and the page SHALL say that alerts stopped only where they had been on.

#### Scenario: A service nobody knows
- **WHEN** the server refuses a browser because its push service is not on the list
- **THEN** the page says that nothing comes to this browser while Dusk is closed, why, and which browsers on this device get notifications
- **AND** it does not say that they stopped, also on the next visit

#### Scenario: Brave as it comes
- **WHEN** Brave refuses to sign up because its push service is off
- **THEN** the page names the setting to switch on and says to start Brave again

#### Scenario: Blocked
- **WHEN** the browser blocks notifications, by the person's choice or because the window is private
- **THEN** the page says where this browser allows them, and that a private window may never allow them
- **AND** in an app of its own the page says where its settings are: on Windows and Linux behind the dots in the title bar, under the name the browser gives them there, and elsewhere with the device

#### Scenario: Another page of this computer in Safari
- **WHEN** Safari blocks Dusk at `127.0.0.1` or `localhost`, which it also does after "Allow" when a page with the same name and another port has alerts already
- **THEN** the page also says so and gives Dusk's other address on this computer, which Safari takes for a page of its own

#### Scenario: Plain http, or an iPhone's Safari
- **WHEN** the page is open over plain http away from Dusk's own computer, or in Safari on an iPhone
- **THEN** the page says to use an https address, or to put Dusk on the Home Screen first and turn alerts on there

#### Scenario: The browser does not reach its push service
- **WHEN** the browser has not signed up a minute after the person allowed alerts, as behind a firewall
- **THEN** the page says that the browser could not reach the service that brings its alerts and what to check, and the button works again

#### Scenario: The browser does not let Dusk work in the background
- **WHEN** the browser refuses that because it does not trust the certificate of the address, or keeps no data for it
- **THEN** the page says that this did not work, why, and what to do about each, and does not send the person to their internet connection

#### Scenario: The browser does not say what it is signed up with
- **WHEN** the browser gives no answer to that question
- **THEN** a person who never allowed alerts reads after three seconds at most that they are off, beside the choice that turns them on
- **AND** any other person reads after ten seconds at most that the page could not check, beside a button to check again
- **AND** each of the two takes twice as long at most where the page has just loaded

#### Scenario: A page that an alert opened on an iPhone
- **WHEN** the browser is signed up and reports a permission as if nobody had allowed alerts, as an iPhone does on a page that an alert opened
- **THEN** the page says that alerts are on

#### Scenario: Dusk stops in between
- **WHEN** the browser signed up and Dusk gives no answer
- **THEN** the page says that this did not work and why, new cards show while Dusk is open, and the next press works
- **AND** it does not say that notifications stopped, also in a browser that does not let go of the sign-up
