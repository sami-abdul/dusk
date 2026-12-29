## ADDED Requirements

### Requirement: The token check follows the matched route

When an access token is set, the server SHALL decide whether a request needs it from the route the server matched for that request, by method and registered pattern. Only the health route, the sign-in route, which takes the token or a phone's one-time code, and the two pages of a tool's sign-in, which each check a secret of their own, SHALL answer without the token. A tool's sign-in callback SHALL answer without it only when the request carries the one-time cookie and state that an earlier signed-in request was given. Any other request to the API SHALL be refused, and a route added later SHALL need the token unless it is added to that short list. Two kinds of answers need no token, because they hold nothing of the person's and never run a route's own code: the files of the page itself, and the answer to a browser's CORS preflight.

#### Scenario: No token on any other route

- **WHEN** a request without the token is sent to any registered route outside the list
- **THEN** the server answers 401 and the route's code does not run

#### Scenario: Another method on an open route

- **WHEN** a request without the token sends a method the open route was not opened for
- **THEN** the server answers 401

#### Scenario: The open routes still work

- **WHEN** a request without the token asks for the health route, or signs in with the right token or a phone's one-time code
- **THEN** the route answers

#### Scenario: A tool's sign-in callback without the token

- **WHEN** a request without the token reaches a tool's sign-in callback
- **THEN** it completes only with the one-time cookie and state that the signed-in start gave, and the server answers 401 to any other

#### Scenario: The page's files and a CORS preflight

- **WHEN** a request without the token asks for a file of the page, or is a browser's CORS preflight
- **THEN** it is answered
- **AND** no route's own code runs

### Requirement: Without a token only the owner's devices get in

A copy without an access token listens on its own computer only, but another program there, such as Tailscale Serve, can publish it to every device of a tailnet or to the internet. The server SHALL take a request as sent from the computer itself only when it asks for a loopback address and carries no header that a proxy adds. Any other request SHALL run a route outside the short list only when Tailscale on that computer reports that it came from a device of the owner: the computer itself, a device signed in as the person who owns the computer, or a device of a person named in the `tailscaleUsers` setting. A browser that the owner signed in with a phone's code gets in as well, see `phone-access`. A computer that carries a tag belongs to nobody. It SHALL count as a person's own only when the tailnet carries that person's login as its name and Tailscale lists nobody else on it, guests aside. A name or an address in the request SHALL count only as far as Tailscale confirms it, and when the server cannot find out, it SHALL refuse. The page SHALL then say that this copy is private and what its owner can do.

#### Scenario: The owner's phone

- **WHEN** a person publishes their copy with Tailscale Serve and opens it on their own phone
- **THEN** it works with nothing to set up, as it did before

#### Scenario: Somebody else on the tailnet

- **WHEN** a partner, a colleague, a guest or a tagged server opens the published address
- **THEN** no route outside the short list runs
- **AND** the page says that this copy is private, names the login the visitor has in Tailscale, and shows nothing of the person's

#### Scenario: The internet

- **WHEN** a request arrives through Tailscale Funnel or through a proxy other than Tailscale Serve
- **THEN** no route outside the short list runs

#### Scenario: A made-up name

- **WHEN** a request names the owner's login in a header but came from somebody else's device
- **THEN** no route outside the short list runs

#### Scenario: Tailscale does not answer

- **WHEN** the server cannot ask Tailscale who a device belongs to
- **THEN** a device it has not seen before is refused
- **AND** a device that Tailscale gave to the owner within the last hour still gets in

#### Scenario: A device that changes hands

- **WHEN** Tailscale no longer gives a device to the owner
- **THEN** within a minute, no new request from it runs a route outside the short list

#### Scenario: A computer with a tag

- **WHEN** a computer with a tag sees one person's devices, but the tailnet does not carry that person's login as its name
- **THEN** nobody gets in through Tailscale until the owner names their login in `tailscaleUsers`

#### Scenario: A copy with a token

- **WHEN** an access token is set
- **THEN** every request needs it or a sign-in made under it, whichever device sent it

### Requirement: Alerts go only where the page would open

The server SHALL keep with a browser's alert subscription who the browser was let in as: the ID of its sign-in, its device on a copy without an access token, or a one-way fingerprint of the token on a copy with one. Before every alert and every test alert the server SHALL ask the rule in front of the API again, and SHALL send nothing to a browser that would not be let in now. A card SHALL count as told only when it was sent to somebody. Settings SHALL show the number of browsers that alerts go to. What is kept SHALL hold neither the token nor anything that opens a session. The page SHALL give its browser's subscription again each time it is let in and each time its connection comes back. When that fails, it SHALL try again a few times with growing waits, and after that only when the page is seen again or the network is back. The page SHALL NOT give a subscription that was made for another key, because no alert reaches it. When alerts stopped reaching a browser that was signed up, Settings SHALL say so there, with the switch that turns them on again.

#### Scenario: The owner's browsers

- **WHEN** an alert is due
- **THEN** it reaches every browser of the owner that has alerts on

#### Scenario: Somebody who is not let in any more

- **WHEN** a person is taken out of `tailscaleUsers`, a device leaves the tailnet or changes hands, a browser is signed out, or the access token changes
- **THEN** no alert goes to their browser, and Settings does not count it
- **AND** a new device that took over the address of an old one does not bring the old one's alerts back

#### Scenario: A browser that is let in again

- **WHEN** a browser with alerts opens the page and is let in, also one whose subscription is older than this rule
- **THEN** alerts reach it again with nothing to press

#### Scenario: The server restarts under an open page

- **WHEN** the server lets an open page in as somebody else after a restart, such as after the access token was removed
- **THEN** alerts keep reaching that browser with nothing to press

#### Scenario: The subscription cannot be given again

- **WHEN** the page's request fails, such as during an update, and its connection stays up
- **THEN** the page tries again by itself, and the server has the browser once as soon as that works
- **AND** Settings says whether alerts still reach this browser, as the server knows it

#### Scenario: A subscription for an older key

- **WHEN** a browser holds a subscription that was made for another key, such as after a fresh install at the same address
- **THEN** Settings says that alerts stopped coming to this browser
- **AND** turning alerts on drops the old subscription and makes a new one

#### Scenario: Tailscale comes up after the server

- **WHEN** Tailscale could not be asked at first and answers later
- **THEN** Settings shows the right number on an open page by itself
- **AND** an alert that nobody could have until then goes with the next sync, once its card was read again

### Requirement: Only Dusk's own page shows and calls it

A person's browser gets into Dusk by itself, whichever page is open in it. The server SHALL therefore tell the browser with every answer that no other page may show it in a frame or load it as a part of itself, except T3's desktop app, which may show Dusk's page as `inside-t3` says. It SHALL refuse every API request that a browser marks as sent by another page, also one of the same site, such as a page on another port of the same computer or on another device of the tailnet. Only the way back from a tool's sign-in SHALL be open to a visit from another site, and SHALL do nothing without the secret that this sign-in was given. An address SHALL only choose what the page shows and SHALL send nothing by itself.

#### Scenario: Dusk in a frame

- **WHEN** a page of another site, or of another port of the same computer, puts Dusk in a frame
- **THEN** the browser shows nothing of Dusk there

#### Scenario: A request of another page

- **WHEN** such a page sends a form, asks for a picture, a script or a stream, or calls a route with a script
- **THEN** no route's own code runs

#### Scenario: A link to Dusk

- **WHEN** a person follows a link to Dusk from another site, with any address after the host outside the API
- **THEN** Dusk opens as usual and changes nothing

#### Scenario: The way back from a sign-in

- **WHEN** a tool's page sends the browser back to Dusk after a sign-in
- **THEN** the sign-in goes on
- **AND** a visit without the secret of a sign-in under way changes nothing
