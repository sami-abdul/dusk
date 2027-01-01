## ADDED Requirements

### Requirement: T3 can send several messages at once

Dusk and its contract check SHALL ask for no WebSocket compression and read a single T3 message or a JSON list in order. Each message SHALL have the same effect as if it arrived alone, including stream acknowledgements and how the reader handles an unreadable message.

#### Scenario: T3 closes after a list

- **WHEN** T3 sends a stream update, an answer and a Pong together and closes the connection
- **THEN** Dusk acknowledges the update on the subscribed connection and keeps the answer
- **AND** a client asking only for a pairing code also keeps its answer

#### Scenario: An unreadable message follows an answer

- **WHEN** a list contains an answer and then a malformed message
- **THEN** the client keeps the answer even if it closes the connection on the next message
