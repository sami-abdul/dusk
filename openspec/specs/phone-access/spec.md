# phone-access Specification

## Purpose
How a phone gets the address, signs in, stays signed in and is signed out.

## Requirements

### Requirement: The code opens Dusk on the phone

The last screen of setup and Settings SHALL show a code that a phone's camera opens as a link to this Dusk. The link SHALL use an address a phone can reach: an https address in the settings, or else the https address that Tailscale forwards to Dusk's port, or else a plain http address in the settings that is not this computer's own loopback address. A Tailscale address in the settings SHALL count only while Tailscale gives no answer. Dusk SHALL ask Tailscale each time the screen opens. When there is no address, the screen SHALL say what is missing and the command that sets it up, and SHALL NOT show a code. An address that Tailscale opens to the internet SHALL NOT be offered, also when the settings name it, and the command shown for it SHALL be one that ends that and leaves what else answers there as it is. An alert SHALL open in the Dusk that the phone already has, whatever address that is.

#### Scenario: Tailscale carries Dusk

- **WHEN** Tailscale forwards an https address to Dusk's port and the person opens the screen with the code
- **THEN** the code is a link to that address, and the address and a short code to type stand beside it

#### Scenario: No address

- **WHEN** Tailscale is missing, signed out or does not forward to Dusk
- **THEN** the screen names that step, shows the command to copy, and offers to check again

#### Scenario: The settings name an address that Tailscale does not carry any more

- **WHEN** the settings name a Tailscale address, and Tailscale answers that nothing forwards it to Dusk or that it is open to the internet
- **THEN** the screen names that step, and shows no code for the address

#### Scenario: Another program is open to the internet beside Dusk

- **WHEN** one address of Tailscale's leads the internet to Dusk and, at another path, to another program
- **THEN** the screen says that Dusk is open to the internet, and its command takes Dusk alone off that address

#### Scenario: The address typed by hand

- **WHEN** Tailscale forwards an address to Dusk and somebody types it on a phone, with nothing set in the settings and no restart
- **THEN** the server answers to that name
- **AND** who is let in is decided as for any other request

#### Scenario: The computer gets another name

- **WHEN** the machine is renamed in Tailscale and the screen with the code opens again, or a request comes for the new name
- **THEN** the code and the server use the new name, and the server no longer answers to the old one

#### Scenario: Tailscale forwards another port

- **WHEN** Tailscale starts to forward another port of the same name to Dusk, and somebody uses Dusk there, with no restart
- **THEN** the page at that port can show and change everything

#### Scenario: An alert on a phone

- **WHEN** the settings name an address that only the computer opens, and a phone that uses Tailscale's address gets an alert
- **THEN** a tap on it opens the card at the address the phone uses

### Requirement: A code signs in once

Each code SHALL work once, for ten minutes, and SHALL stop working when a newer one is made or when a phone or browser is signed out. A screen that opens SHALL show the code there is while it is unused and has at least two minutes left. The page SHALL take the code out of the address before it does anything else, and SHALL spend it only when the person presses the button. Signing in SHALL set a cookie that scripts cannot read, and SHALL NOT return the access token. A browser that signed in with a code SHALL NOT open setup by itself. When the answer to a sign-in is lost, the same page SHALL be able to ask again with the same code. A browser that is signed in and signs in again SHALL stay the same sign-in. On a copy without an access token, the computer that Dusk runs on gets in without a sign-in, and a code used there SHALL make none.

#### Scenario: First sign-in

- **WHEN** the person scans a fresh code and presses the button
- **THEN** the phone is signed in, and the screen on the computer says so

#### Scenario: Setup is still open on the computer

- **WHEN** a phone signs in with the code of setup's last screen before setup is finished
- **THEN** the phone shows how to put Dusk on its Home Screen and then the inbox, and setup goes on where it is open

#### Scenario: Used or old code

- **WHEN** a code that was used, replaced or is older than ten minutes is opened
- **THEN** the page says that it no longer works and how to get a new one, and nothing is signed in

#### Scenario: Another page of the same browser is open

- **WHEN** a signed-in browser signs in again in a second page, while the first one holds a half-written answer
- **THEN** the first page goes on and keeps it, and Settings lists the browser once

#### Scenario: The answer is lost

- **WHEN** the network goes away right after the press and the person presses again
- **THEN** the phone is signed in once
- **AND** somebody else with that code is refused

### Requirement: A phone stays signed in until it is signed out

A sign-in SHALL last while it is used and SHALL end after 90 days without use. It SHALL end when the person signs it out and when the access token changes. It SHALL work whether or not an access token is set. A sign-in made with a code SHALL last also when its person is later left out of the people whose Tailscale devices get in, and Settings SHALL say so.

#### Scenario: Closed and opened again

- **WHEN** the browser or the phone was closed and Dusk is opened again
- **THEN** the person is still signed in

#### Scenario: Another access token

- **WHEN** Dusk starts with an access token other than the one the sign-ins were made under, or with one where there was none
- **THEN** every sign-in has ended

### Requirement: Signed-in devices are listed and can be signed out

Settings SHALL list every signed-in phone and browser with a plain name, when it signed in and when it was last used, and SHALL mark the one in use. Signing one out SHALL refuse its next request, close its live updates and stop its alerts at once. It SHALL end every sign-in to a tool that is under way, since the pages of those ask for no sign-in to Dusk. On a copy without an access token it SHALL also keep out the Tailscale device of that sign-in, until it signs in with a new code. Where Tailscale lets the owner's devices in, the question before it SHALL say to remove a lost phone in Tailscale too. The list SHALL hold no text that a browser sent. The server SHALL ask the rule again right before a request acts or stores something, and a request SHALL have five minutes to arrive. Browsers that signed up for alerts before they had a sign-in of their own SHALL go on getting them, and the list SHALL say how many there are, with a button that ends those alerts.

#### Scenario: A lost phone

- **WHEN** the person signs a phone out on the computer
- **THEN** its open page stops getting updates and shows the sign-in, and it gets no more alerts
- **AND** a code that this phone showed before does not let it in again

#### Scenario: The rule is asked again

- **WHEN** a request would make a code, have Tailscale lead an address here, answer an agent, change something in a tracker, or store a file, a key, a machine or a sign-in to a tool, and its phone is signed out by then
- **THEN** nothing is made, sent or stored, and the same can still be done from somewhere else

#### Scenario: A sign-in to a tool is under way

- **WHEN** a phone opened the sign-in to a tool in Settings and is signed out before it is done
- **THEN** its link opens nothing, and nobody comes back from the tool's page with an account

#### Scenario: Alerts from before the update

- **WHEN** two browsers signed up for alerts before the update and one of them signs in again
- **THEN** both get alerts, the list shows the one by its name and says that there is one more
- **AND** a press and a yes end the alerts of that one

#### Scenario: A lost phone on the owner's own Tailscale account

- **WHEN** no access token is set and the person signs out a phone that Tailscale gives to the owner
- **THEN** that phone is refused although Tailscale would let it in, and a new code lets it in again

#### Scenario: Tailscale was silent while the phone was signed in

- **WHEN** Tailscale did not say whose device it is until the person signs such a phone out
- **THEN** that phone is refused in the same way when its browser comes back

#### Scenario: Signing out does not work

- **WHEN** the person signs a phone out and the server does not answer or refuses
- **THEN** the question about that phone stays, says why, and can be answered again

#### Scenario: A device that never used a code

- **WHEN** no access token is set and a device of the owner's Tailscale account opens Dusk without a code
- **THEN** it is not in the list, and Settings says where to remove a lost one

### Requirement: Nothing stays on a phone that was signed out

At the first refusal the page SHALL drop cards, conversations and typed text from its memory, from the browser's storage and caches, and SHALL take back the alerts that still stand on the device. It SHALL then show the sign-in. The browser SHALL be told to keep no answer of the server's API. The server SHALL mark such a refusal, and the page SHALL NOT take any other 401 for one. When a refusal is not a signing out, because the server cannot find out now whose device it is, because an update ended the older kind of sign-in, or because the access token was set or changed and the browser runs on that computer, the page SHALL ask for a sign-in and SHALL keep typed text. While the server cannot find out whose device it is, the page SHALL ask again by itself and SHALL open once it is let in. When a browser whose sign-in ended gets in another way, the server SHALL take the old cookie from it, so that a later refusal does not look like a signing out.

#### Scenario: The phone is opened after it was signed out

- **WHEN** a signed-out phone's page asks the server for anything
- **THEN** the sign-in shows, and no card, name, message or typed text is left in the page, its storage or its caches

#### Scenario: Tailscale does not answer

- **WHEN** the server refuses a device only because Tailscale does not answer, or because its command is away while it is updated
- **THEN** the page keeps what was typed, and it is there again once the device is let in, without a press

#### Scenario: The access token changes

- **WHEN** Dusk starts with another access token, while a browser on the same computer and a phone are signed in
- **THEN** the browser asks for a sign-in and keeps what was typed, and nothing stays on the phone

#### Scenario: Something in front of Dusk refuses

- **WHEN** a proxy between the browser and Dusk answers with a 401 of its own
- **THEN** the page asks for a sign-in and keeps what was typed

### Requirement: The address asked for never lets anybody in

The server SHALL NOT take a request as sent from the computer itself because of the host it asks for. A request that came through any proxy SHALL count as somebody else's, whatever host it names, and SHALL need a sign-in, the access token or a device that Tailscale gives to the owner.

#### Scenario: A visitor asks for this computer

- **WHEN** a device on the same network sends `127.0.0.1`, `localhost` or `[::1]` as the host through Tailscale
- **THEN** the server treats it as that device, and answers 401 unless the device is let in

#### Scenario: Somebody else on the same network

- **WHEN** a device without a sign-in that is not the owner's asks for data
- **THEN** the server answers 401

### Requirement: Guessing is limited and locks nobody out

After ten different wrong codes or tokens within a minute, the server SHALL refuse further typed ones from that visitor for the rest of the minute, also a right one, and after a hundred from all visitors together it SHALL refuse them from every visitor. The same wrong one again SHALL NOT count, since it is no new guess. The visitors of a proxy on another computer SHALL be told apart by the address it names, and SHALL have a hundred together. The code of the link SHALL NOT count and SHALL NOT be refused for this reason. The computer that Dusk runs on SHALL have a count of its own, which nobody else can use up.

#### Scenario: Somebody guesses

- **WHEN** a visitor typed ten wrong codes within a minute
- **THEN** the next one is refused, with the words to wait a minute

#### Scenario: Several people come through a proxy on another computer

- **WHEN** one of them typed ten wrong codes within a minute
- **THEN** that one waits, and the others can still sign in

#### Scenario: A forgotten script

- **WHEN** a script on the computer keeps bringing an old access token
- **THEN** the other scripts there, which bring the right one, are let in

#### Scenario: Somebody tries to keep the owner out

- **WHEN** strangers keep sending wrong codes from many addresses
- **THEN** a phone that scans a fresh code is signed in
- **AND** a person at the computer itself can sign in with the access token

### Requirement: The cookie tells nothing

The cookie of a sign-in SHALL hold a random value and nothing else. Over https it SHALL be marked `Secure` and carry a name that only this exact host can set, and the server SHALL read no other. In a browser it SHALL be `SameSite=Strict`. The one for the window of T3's desktop app has a name of its own and is `SameSite=None` and `Partitioned`, and "The sign-in in T3's window" in `inside-t3` says for what it counts. The server SHALL take the scheme from a proxy only on a connection from this computer.

#### Scenario: Behind Tailscale

- **WHEN** a phone signs in through Tailscale's https address
- **THEN** its cookie is named with `__Host-`, and is `Secure`, `HttpOnly` and `SameSite=Strict`

#### Scenario: Another computer sets the cookie

- **WHEN** another computer of the same tailnet makes the owner's browser bring a cookie that is not its own
- **THEN** over https the server takes no notice of it

#### Scenario: Somebody copies the database

- **WHEN** somebody reads the server's stored sign-ins
- **THEN** they hold hashes, none of them opens Dusk, and no code is among them

#### Scenario: Two copies on one computer

- **WHEN** a browser is signed in to two copies that run on one computer at different ports
- **THEN** both stay signed in

### Requirement: The sign-in page says where to find the code

The page SHALL take a code or the access token in one field, and SHALL say where to find them in plain words. It SHALL NOT claim to be reconnecting. After signing in the person SHALL be where they were.

#### Scenario: Wrong code

- **WHEN** the person types a code that does not work
- **THEN** the page says so and keeps the field ready for another

### Requirement: One press sets Tailscale up

When Tailscale is there and does not carry Dusk, the screen SHALL offer a button that runs the shown command, and SHALL keep the command under it. The button SHALL take an https port that serves nothing yet, SHALL NOT change or replace an address that serves something, and SHALL NOT open an address to the internet. A port counts as used when Tailscale has something there, and also when another program answers there at the computer's Tailscale address. When Tailscale answers with a link to allow https first, the screen SHALL show that link, and SHALL show the code by itself once that is done. Only somebody who is let in SHALL be able to press the button, and who gets in at the new address SHALL be decided as for any other request.

#### Scenario: One press

- **WHEN** Tailscale leads nothing to Dusk and the person presses the button
- **THEN** the screen shows the code for the new address, with nothing to set and no restart

#### Scenario: The port is taken

- **WHEN** another service already answers at the machine's https address
- **THEN** Dusk gets another https port, and the other service stays as it was

#### Scenario: Another program uses the port without Tailscale

- **WHEN** a web server on the computer answers at port 443 of its Tailscale address, and Tailscale knows nothing of it
- **THEN** the button and the shown command take another https port
- **AND** it is the same for one that answers at `127.0.0.1` where Tailscale runs without a network interface

#### Scenario: Https has to be allowed first

- **WHEN** Tailscale answers with a link where the person has to allow https
- **THEN** the screen leads to that page, and shows the code without another press after the person allowed it

#### Scenario: Tailscale refuses

- **WHEN** Tailscale does not let Dusk change its settings
- **THEN** the screen says why, in Tailscale's own words, and shows the command to type, for an administrator where Tailscale asks for one
- **AND** both stay there, on every screen, until somebody presses the button again or an address leads to Dusk
- **AND** it is the same when Tailscale refuses only after the person allowed https

#### Scenario: The command hangs

- **WHEN** the command neither ends nor names a page to open
- **THEN** the press has an answer after 15 seconds, everything the command started is ended, and the next press works

#### Scenario: Open to the internet

- **WHEN** Tailscale opens Dusk to the internet, at a whole address or at one path of it
- **THEN** there is no button, and the screen shows the command that ends that
- **AND** until then Dusk finds no address of the computer, also when another one is private
