## ADDED Requirements

### Requirement: The Last Screen Offers Only What Exists
The last screen of setup SHALL say how Dusk gets on a phone in a way that works today: open the address of this Dusk in the phone's browser, put it on the Home Screen, and turn on alerts there. It SHALL NOT name an app or a store, and SHALL NOT show a code that nothing opens. The picture of an alert SHALL show what a real alert shows. The reminder in the side bar SHALL open the same steps.

#### Scenario: Dusk has an address a phone can open
- **WHEN** the settings name an address other than that of the computer itself, the one address the server takes changes from
- **THEN** the screen shows that address to copy, and the steps for an iPhone and for Android

#### Scenario: Address from Tailscale
- **WHEN** the address belongs to a tailnet, where Dusk opens on its owner's devices only
- **THEN** the first step says that Tailscale must be on there and signed in as the owner

#### Scenario: Dusk is reachable on its own computer only
- **WHEN** the settings name no such address, as on a new install
- **THEN** one line says that a phone needs an address that reaches this computer, and where the README explains it

#### Scenario: Address without https
- **WHEN** the address of this Dusk is a plain http address
- **THEN** the screen says that alerts reach a phone only over https
