# one-machine-list Specification

## Purpose
How setup's machine step shows this device, its paired machines and the machines T3 links to in one list.

## Requirements

### Requirement: One List Of Machines On Step 2
Setup's step 2 SHALL show one list of machines: this device first, then the paired machines, the machines T3 links to, and the T3 servers a tailnet scan found. Each row SHALL show the machine's name, its state with the route in use or the reason, and at most one button for what puts it right. The head SHALL say how many of the listed machines are connected. While Tailscale is on this device, a button at the end of the list, "Look for more through Tailscale", SHALL start the tailnet scan. No screen SHALL say "tailnet". Route choices and turning a machine off SHALL stay in Connections. The list SHALL NOT be cut at a fixed number of machines. A replay SHALL show the live states and change nothing. When no other machine is known it SHALL add sample machines, marked as examples and not counted.

#### Scenario: Replay with sample machines
- **WHEN** a replay opens step 2 and no machine but this device is known
- **THEN** one list shows this device and the samples, each marked as an example, the head counts this device alone, and no row has a button

#### Scenario: Linked machine arrives
- **WHEN** the setup map lists a machine this device's T3 links to
- **THEN** it appears in the same list with its state and a Connect button
