## ADDED Requirements

### Requirement: The plan description matches the agreement
Settings SHALL describe reading finished runs when the plan has permission or the person is choosing a plan that requests that permission.

#### Scenario: An earlier agreement
- **WHEN** the current plan lacks permission to check finished runs
- **THEN** the invitation offers Turn on and the general description omits the check until the person turns it on

### Requirement: The agent owns the step that invites an objection
A plain question about what the agent will do unless the person objects SHALL offer a written reply, Not now and Close.

#### Scenario: The agent will archive a folder
- **WHEN** the agent says it will archive a folder unless the person objects
- **THEN** the card offers neither Done nor approval

### Requirement: Drafts keep requests visible without closing labels
A draft card SHALL preserve the agent’s explanation and each request while hiding the closing state, field names and default.

#### Scenario: A draft needs another decision
- **WHEN** the closing lines ask about sending the draft and picking a date
- **THEN** both requests remain visible as items without raw closing lines
