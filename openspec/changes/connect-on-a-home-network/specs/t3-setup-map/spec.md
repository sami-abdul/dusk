## ADDED Requirements

### Requirement: The List Says How A Missing Computer Comes In
Once T3 on this computer is open and has named the machines it links to, step 2 SHALL have one line under the list: "A computer is missing? Link it in T3: Settings, Environments, Linked environments. It shows up here by itself." The line SHALL NOT show while T3 is still asked for them, while it is closed, or while this computer never had one, because something else comes first then.

#### Scenario: One account and no link
- **WHEN** two computers are signed in to the same T3 Connect account, T3 here does not link to the other one, and the person opens step 2
- **THEN** the list has this computer alone, and the line under it says where to link the other one

#### Scenario: Linked while step 2 is open
- **WHEN** the person links the other computer in T3 while step 2 is open
- **THEN** it comes to the list without a press or a reload, and nothing connects it before the press

#### Scenario: T3 is closed
- **WHEN** T3 on this computer is closed as step 2 opens
- **THEN** its row says to open it, and the line does not show

### Requirement: T3 Connect Named Beside Tailscale
Where setup or Connections says how to reach a machine that has no address this app can use, or that a pairing link does not reach, it SHALL name T3 Connect beside Tailscale. T3 on this device puts the address of T3 Connect into its own link to a machine, so the text SHALL say to link the machine in T3 here for that. Without T3 on this device it SHALL name Tailscale alone. The answer to a link that only works on its own machine SHALL stay at two sentences, the reason and the link in T3, and `docs/t3.md` holds the way over Tailscale HTTPS.

#### Scenario: No address
- **WHEN** T3 here links to Attic and has no address for it that this app can use
- **THEN** its row says to turn on T3 Connect there and link it again in T3, or to turn on Tailscale on both and pair it with a link

#### Scenario: A link over Tailscale while that is off here
- **WHEN** the person pastes a link to a Tailscale address, Tailscale does not run on this device, and T3 is on it
- **THEN** the answer says to turn on Tailscale, or to link that machine in T3 here, which works over T3 Connect too

#### Scenario: The same without T3 here
- **WHEN** no T3 is on this device
- **THEN** the answer names Tailscale alone
