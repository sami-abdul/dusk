## ADDED Requirements

### Requirement: Send the answer to the question the person read

A new press SHALL identify the question, advice, ordered choices with recommendations, and named recipient as displayed. The server SHALL check these on receipt, after Undo and before delivery. A missing recipient retains its own error.

#### Scenario: The list changes before delivery

- **WHEN** any of these details changes under the same ID before the answer leaves
- **THEN** the answer stays back with the person's words and asks them to look again

#### Scenario: A thread name gets a new ID

- **WHEN** the same thread name points to a new ID before the first delivery attempt
- **THEN** Dusk sends the answer once to that new thread
- **AND** an answer already tried on the previous thread comes back instead of going to another thread

#### Scenario: Compatibility

- **WHEN** the list is unchanged or an older press has no comparison field
- **THEN** the usual checks allow delivery and the dashboard omits the comparison field

#### Scenario: A new page repeats a press an older server took

- **WHEN** a stored press has no comparison field and the new request adds only that field
- **THEN** the server acknowledges the original press once and still refuses a different answer
