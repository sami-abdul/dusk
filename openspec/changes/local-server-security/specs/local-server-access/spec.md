## ADDED Requirements

### Requirement: The token check follows the matched route

When an access token is set, the server SHALL decide whether a request needs it from the route the server matched for that request, by method and registered pattern. Only the health route, the sign-in route and the redemption of a phone's one-time pairing code SHALL answer without the token. A tool's sign-in callback SHALL answer without it only when the request carries the one-time cookie and state that an earlier signed-in request was given. Any other request SHALL be refused, and a route added later SHALL need the token unless it is added to that short list.

#### Scenario: No token on any other route

- **WHEN** a request without the token is sent to any registered route outside the list
- **THEN** the server answers 401 and the route's code does not run

#### Scenario: Another method on an open route

- **WHEN** a request without the token sends a method the open route was not opened for
- **THEN** the server answers 401

#### Scenario: The open routes still work

- **WHEN** a request without the token asks for the health route, signs in with the right token, or redeems a phone's pairing code
- **THEN** the route answers as before

#### Scenario: A tool's sign-in callback without the token

- **WHEN** a request without the token reaches a tool's sign-in callback
- **THEN** it completes only with the one-time cookie and state that the signed-in start gave, and the server answers 401 to any other
