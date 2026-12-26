## ADDED Requirements

### Requirement: The Last Screen Offers Only What Exists
The last screen of setup SHALL say how Dusk gets on a phone in a way that works today: scan the code that opens this Dusk in the phone's browser, or open its address there, put it on the Home Screen, and turn on alerts. It SHALL NOT name an app or a store, and SHALL NOT show a code that nothing opens. Opened on a phone, it SHALL show no code to scan with that phone. The picture of an alert SHALL show what a real alert shows. The reminder in the side bar SHALL open the same steps.

#### Scenario: Dusk has an address a phone can open
- **WHEN** `phone-access` finds an address of this Dusk that a phone can open
- **THEN** the screen shows the code, that address to copy, and the steps for an iPhone and for Android

#### Scenario: Address from Tailscale
- **WHEN** the address belongs to a tailnet
- **THEN** the first step says that Tailscale must be on there

#### Scenario: Dusk is reachable on its own computer only
- **WHEN** there is no such address, as on a new install
- **THEN** the screen says what is missing, with the command that sets it up, and shows no code

#### Scenario: Address without https
- **WHEN** the address of this Dusk is a plain http address
- **THEN** the screen says that alerts reach a phone only over https
