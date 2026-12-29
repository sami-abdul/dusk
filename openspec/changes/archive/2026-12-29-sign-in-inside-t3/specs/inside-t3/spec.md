## ADDED Requirements

### Requirement: The sign-in in T3's window
Where Dusk asks for a sign-in, a person SHALL be able to sign in on Dusk's page in the window of T3's desktop app and stay signed in there. That sign-in SHALL have a cookie of its own, which the browser keeps for T3's window alone, and SHALL count only for requests from Dusk's own page. The cookie of every other browser, and the checks of the address and of where a request comes from, SHALL stay as they are. The list of sign-ins SHALL name T3's window. Where the window keeps no cookie, the page SHALL say so and name the browser as the way to go on. What opens in the browser from there has no sign-in in it, so after such a sign-in a file of Dusk's own SHALL be saved from the window, and a sign-in to a tool that cannot finish there SHALL name the browser. A cookie belongs to a computer and not to a port: a program that serves a page at the same address on another port, and that T3's window shows, is trusted as it is in any browser.

#### Scenario: An access token
- **WHEN** a person types the access token on Dusk's page in T3's window
- **THEN** Dusk opens there, and does so again after T3 was closed

#### Scenario: Another page in T3's window
- **WHEN** a page of anybody else in T3's window asks Dusk for something, and the browser sends the cookie along
- **THEN** Dusk refuses

#### Scenario: Signed out
- **WHEN** the person ends the sign-in called "T3's window" on another device
- **THEN** Dusk's page in T3's window asks for a sign-in again

#### Scenario: A picture, after a sign-in in T3's window
- **WHEN** the person presses "Open original" on a picture
- **THEN** T3 asks where to save it, and no browser asks for a sign-in
