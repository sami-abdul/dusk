# one-machine-list Specification

## Purpose
How setup's machine step shows this device, its paired machines and the machines T3 links to in one list.

## Requirements

### Requirement: One List Of Machines On Step 2
Setup's step 2 SHALL show one list of machines. It SHALL start with this device and the machines the step already has, each paired machine with its route choice and an include toggle, and SHALL add the setup map's other machines below them with their routes, online state, and Pair or Pair with code. The head SHALL show the live count and "Look on my tailnet". The list SHALL NOT be cut at a fixed number of machines.

#### Scenario: Replay with sample machines
- **WHEN** a replay opens step 2 with no machines supplied
- **THEN** one list shows this device and the samples, and choosing a route or leaving a machine out changes the live count

#### Scenario: Linked machine arrives
- **WHEN** the setup map lists a machine this device's T3 links to
- **THEN** it appears in the same list, below the paired machines, with a Pair button

### Requirement: Machine Workspaces Stay Apart From Projects
Setup's snapshot SHALL give each paired machine's workspace an ID no project can have, the same in every scan. A choice saved under the machine's former plain ID SHALL still apply to it when no project has that ID and no choice is saved under the machine's own ID.

#### Scenario: Machine and project share a name
- **WHEN** a paired machine is named like a project on this device
- **THEN** the snapshot shows the project and the machine as two workspaces, and the project keeps its thread count, its ID and its saved name

#### Scenario: Choice saved under the old ID
- **WHEN** a name or merge was saved for a machine's workspace under its former plain ID
- **THEN** the snapshot still applies it to that machine
