## ADDED Requirements

### Requirement: Local tool calls stay on this computer

When T3 advertises a loopback origin, Dusk SHALL check that the server identifies itself as the T3 of the configured folder and use its local tool server for plans, settlements and answers. It SHALL NOT fall back to the relay if that server fails to answer or has another identity.

#### Scenario: Connect is on

- **WHEN** the command would print the relay address and the local T3 answers with the expected ID
- **THEN** Dusk calls the local tool server, asking for a token only after a challenge

#### Scenario: An old address is occupied

- **WHEN** another program answers on the port
- **THEN** it gets no token and no tool call, and the next call checks again

#### Scenario: T3 restarts

- **WHEN** T3 returns on a new port
- **THEN** the next call uses the new port without first sending to the old one

#### Scenario: The command still supplies the address

- **WHEN** the runtime has no origin or identifies a non-loopback host
- **THEN** Dusk keeps using the command to find the tool server
