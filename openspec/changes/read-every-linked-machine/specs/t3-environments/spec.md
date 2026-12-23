## ADDED Requirements

### Requirement: A Long Thread List Gets Its Time
The server SHALL ask T3 to leave idle agent-made threads and older settled threads out of its thread list. It SHALL keep a new connection whose thread list is still arriving, however long that takes, and SHALL give up on it only when nothing but answers to its own Pings arrived for a minute. After that it SHALL connect again as after any lost connection. While T3 has accepted the connection and the list is not complete, the machine SHALL count as connecting. An open connection SHALL end when a Ping is not answered and nothing else arrived since.

#### Scenario: Slow line
- **WHEN** a machine's thread list takes forty seconds to arrive
- **THEN** the machine shows as connecting meanwhile, and its threads appear without a second attempt

#### Scenario: Nothing arrives
- **WHEN** T3 accepts the connection and sends nothing
- **THEN** the server gives up after a minute and connects again

#### Scenario: Line that ends in the middle
- **WHEN** part of the list arrived and then nothing more for a minute
- **THEN** the server gives up and connects again

#### Scenario: T3 that does not know the options
- **WHEN** an older T3 ignores the wish for a shorter list
- **THEN** its threads show as before, and agent-made and settled ones stay out
