## ADDED Requirements

### Requirement: One List Of Machines On Step 2
Setup's step 2 SHALL show one list of machines. It SHALL start with this device and the machines the step already has, each paired machine with its route choice and an include toggle, and SHALL add the setup map's other machines below them with their routes, online state, and Pair or Pair with code. The head SHALL show the live count and "Look on my tailnet". The list SHALL NOT be cut at a fixed number of machines.

#### Scenario: Replay with sample machines
- **WHEN** a replay opens step 2 with no machines supplied
- **THEN** one list shows this device and the samples, and choosing a route or leaving a machine out changes the live count

#### Scenario: Linked machine arrives
- **WHEN** the setup map lists a machine this device's T3 links to
- **THEN** it appears in the same list, below the paired machines, with a Pair button

### Requirement: Machine Workspaces Stay Apart From Projects
When setup's snapshot adds a paired machine's threads beside the history reader's projects, a machine whose workspace ID matches a project's SHALL get its own workspace with a distinct ID, and every other workspace SHALL keep its ID.

#### Scenario: Machine and project share a name
- **WHEN** a paired machine is named like a project on this device
- **THEN** the snapshot shows the project and the machine as two workspaces, and the project keeps its thread count and its ID
