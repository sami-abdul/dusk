## ADDED Requirements

### Requirement: The Last Screen Offers Only What Exists
The last screen of setup SHALL say how Dusk gets on a phone in a way that works today: open the address of this Dusk in the phone's browser, put it on the Home Screen, and turn on alerts there. It SHALL NOT name an app or a store, and SHALL NOT show a code that nothing opens. The picture of an alert SHALL show what a real alert shows. The reminder in the side bar SHALL open the same steps.

#### Scenario: Dusk has an address a phone can open
- **WHEN** the settings name an address other than that of the computer itself, or the person opened Dusk over one
- **THEN** the screen shows that address to copy, the one in the settings first, and the steps for an iPhone and for Android

#### Scenario: Dusk is reachable on its own computer only
- **WHEN** no such address is known, as on a new install
- **THEN** one line says that a phone needs an address that reaches this computer, and where the README explains it

#### Scenario: Setup is opened on the phone
- **WHEN** the person goes through setup on the phone itself
- **THEN** the screen starts with the Home Screen, since the address is open already
- **AND** a tablet, and a phone that opened another address, still see the address

#### Scenario: Address without https
- **WHEN** the address of this Dusk is a plain http address
- **THEN** the screen says that alerts reach a phone only over https
