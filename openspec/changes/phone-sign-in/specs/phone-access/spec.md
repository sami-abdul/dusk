## ADDED Requirements

### Requirement: The code opens Dusk on the phone

The last screen of setup and Settings SHALL show a code that a phone's camera opens as a link to this Dusk. The link SHALL use an address a phone can reach: the one in the settings when it is not this computer's own loopback address, or else the https address that Tailscale forwards to Dusk's port. When there is none, the screen SHALL say what is missing and the command that sets it up, and SHALL NOT show a code. An address that Tailscale opens to the internet SHALL NOT be used.

#### Scenario: Tailscale carries Dusk

- **WHEN** Tailscale forwards an https address to Dusk's port and the person opens the screen with the code
- **THEN** the code is a link to that address, and the address and a short code to type stand beside it

#### Scenario: No address

- **WHEN** Tailscale is missing, signed out or does not forward to Dusk
- **THEN** the screen names that step, shows the command to copy, and offers to check again

### Requirement: A code signs in once

Each code SHALL work once, for ten minutes, and SHALL stop working when a newer one is made. The page SHALL take the code out of the address before it does anything else, and SHALL spend it only when the person presses the button. Signing in SHALL set a cookie that scripts cannot read, and SHALL NOT return the access token.

#### Scenario: First sign-in

- **WHEN** the person scans a fresh code and presses the button
- **THEN** the phone is signed in, and the screen on the computer says so

#### Scenario: Used or old code

- **WHEN** a code that was used, replaced or is older than ten minutes is opened
- **THEN** the page says that it no longer works and how to get a new one, and nothing is signed in

#### Scenario: Guessing

- **WHEN** ten wrong codes or tokens were tried within a minute
- **THEN** every further try in that minute is refused, also a right one

### Requirement: A phone stays signed in until it is signed out

A sign-in SHALL last while it is used and SHALL end after 90 days without use. It SHALL end when the person signs it out and when the access token changes. It SHALL work whether or not an access token is set.

#### Scenario: Closed and opened again

- **WHEN** the browser or the phone was closed and Dusk is opened again
- **THEN** the person is still signed in

#### Scenario: Another access token

- **WHEN** Dusk starts with an access token other than the one the sign-ins were made under
- **THEN** every sign-in has ended

### Requirement: Signed-in devices are listed and can be signed out

Settings SHALL list every signed-in phone and browser with a plain name, when it signed in and when it was last used, and SHALL mark the one in use. Signing one out SHALL refuse its next request, close its live updates and stop its alerts at once. The list SHALL hold no text that a browser sent.

#### Scenario: A lost phone

- **WHEN** the person signs a phone out on the computer
- **THEN** its open page stops getting updates and shows the sign-in, and it gets no more alerts

### Requirement: The phone's address needs a sign-in

A request for an address that Dusk found by itself SHALL need a sign-in or the access token, also when no access token is set. Where the server itself can prove that the request comes from the owner, that proof SHALL count as well. The routes that are open to everyone stay open there.

#### Scenario: Somebody else on the same network

- **WHEN** a device without a sign-in asks for data on that address
- **THEN** the server answers 401

### Requirement: The sign-in page says where to find the code

The page SHALL take a code or the access token in one field, and SHALL say where to find them in plain words. It SHALL NOT claim to be reconnecting. After signing in the person SHALL be where they were.

#### Scenario: Wrong code

- **WHEN** the person types a code that does not work
- **THEN** the page says so and keeps the field ready for another
